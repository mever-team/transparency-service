import json
import csv


from aicard.card import ModelCard
from aicard.service.converters import card2format
from aicard.service.email import EmailVerification
from aicard.service.server_card_entry import ModelCardEntry
from aicard.service.assistants import Assistant, SemanticMatcher
from aicard.service.monitoring import SystemMonitor
from aicard.service import users
from aicard.service import converters
from aicard.service.logger import Logger
from aicard.utils.eval_adapter.eval_adapter import eval_adapter
from aicard.service.jobs_tracker import CardJobsTracker, Job
from flask import Flask, abort, redirect, request, jsonify, send_from_directory, Response, url_for
from threading import Lock
from dotenv import dotenv_values
from werkzeug.exceptions import HTTPException, Forbidden, NotFound, Unauthorized
from urllib.parse import unquote
import os.path
import traceback
import secrets
import time
import re
import pathlib
from typing import Any
from email_validator import validate_email, EmailNotValidError


def exists(condition:str|ModelCardEntry|Any|None, message: str):
    # empty strings are allowed
    if condition is not None and isinstance(condition, str): return condition
    if not condition: abort(404, description=message)
    return condition

def serve(
    assistants: dict[str, Assistant]=dict(),
    redirect_index: str|None = None,
    admin_username: str|None = None,
    admin_password: str|None = None,
    env: str|None = None, # retrieve missing arguments from a .env file. That can have fields USER PASS INDEX LOG (the last is the log_file)
    token_expiration_secs: int = 60*60,
    report_spacing_secs: int = 60*5,
    root:str|None = "db", # None or "" initializes a non-persistent database for testing
    log_file:str|None = None, # None or "" uses the console for logging
    silent:bool=False,
    static:str = "ui",
    domain_prefix:str="/transparency",
    third_party_audience: str|None = None,
    third_party_url: str|None = None,
    feature_extractor: SemanticMatcher|None = None,
    email_verification: EmailVerification|None = None,
    jobs_tracker: CardJobsTracker = CardJobsTracker(),
    max_agents_per_user = 3,
    monitor_window=1440,
):
    static = os.path.abspath(static)
    if env: config = dotenv_values(env)
    else: config = dict()
    if not admin_username: admin_username = config.get("USER")
    if not admin_password: admin_password = config.get("PASS")
    if not redirect_index: redirect_index = config.get("INDEX")
    if not log_file: log_file = config.get("LOG", log_file)
    if not third_party_audience: third_party_audience = config.get("THIRD_PARTY_AUDIENCE")
    if not third_party_url: third_party_url = config.get("THIRD_PARTY_URL")
    assert admin_username, f"Admin username not found in {env} USER or arguments"
    assert admin_password, f"Admin password not found in {env} PASS or arguments"
    if not redirect_index: redirect_index = "index.html"
    #assert redirect_index, f"Index route to redirect not found in {env} INDEX or arguments"
    import logging

    # disable flask logging
    log = logging.getLogger("werkzeug")
    log.setLevel(logging.ERROR)
    log.disabled = True

    card_cache_lock = Lock()
    card_cache: dict[int, ModelCardEntry | None] = dict()
    logger = Logger(log_file, silent=silent)
    monitor = SystemMonitor(logger=logger, window=monitor_window) # immediately after logger
    auth_lock = Lock()
    report_lock = Lock()
    user2last_report = dict() # last report timestamps to impose report rate limits
    token2expiration = dict() # expiration of logged in sessions
    token2user = dict() # TODO: user management is never cleared by gc - consider doing so if we have many users in the future
    user2agent_use = dict() # count usage of agents per user
    verification_tokens = {}
    for assistant in assistants.values():
        assistant.start(logger)
    conn = users.UserDB(logger=logger, root=root)
    app = Flask(__name__)
    empty_card = ModelCard()
    last_front_page_data = {"time": 0, "total": 0, "jsonified": ""}

    def register_third_party_token(token, user, email):
        # TODO: This strategy for occupying user names could prove frustrating. Consider some way of utilizing emails for uniqueness in the future.
        if not user: abort(401, description="Invalid username from third-party provider")
        with auth_lock:
            if token2user.get(token)==user: return
        normalized_email = (email or "").strip().lower()
        cursor = conn.conn.cursor()
        cursor.execute("SELECT username, email FROM users WHERE username = ?", (user,))
        row = cursor.fetchone()
        if not row:
            conn.insert_user("users", user, normalized_email, "", commit=True)
            db_username = user
        else:
            db_username, db_email = row
            if (db_email or "").strip().lower() != normalized_email:
                abort(403, description="Your username is occupied by another email account")
        with auth_lock: token2user[token] = db_username
    third_party_auth = users.CookieAuthenticator(third_party_url, third_party_audience, register_third_party_token, logger=logger) if third_party_url and third_party_audience else None

    def find_card(card_id: int):
        assert isinstance(card_id, int), "Card identifier must be an integer"
        with card_cache_lock:
            card = card_cache.get(card_id, None)
            if card is None:
                # load the card from the database
                cursor = conn.conn.cursor()
                cursor.execute("SELECT * FROM cards WHERE id = ?", (card_id,))
                row = cursor.fetchone()
                if row:
                    col_names = [desc[0] for desc in cursor.description]
                    flattened = dict(zip(col_names, row))
                    card_creator = flattened.pop("user", "")
                    flattened.pop("id", None)
                    model_card = ModelCard()
                    model_card.data.assign_flattened(flattened)
                    card = ModelCardEntry(model_card, card_creator, conn)
                    card.card_id = card_id
                    card_cache[card_id] = card
                cursor.execute("SELECT message FROM card_children WHERE parent_id = ? AND child_id = ?", (card_id, card_id))
                msg_row = cursor.fetchone()
                if card is None: return card
                card.message = msg_row[0] if msg_row and msg_row[0] else ""
            else:
                card.touch()
        return card

    @app.route(domain_prefix+"/<path:path>")
    def static_proxy(path):
        if domain_prefix: path = "."+domain_prefix+"/"+path
        safe_path = os.path.abspath(os.path.join(static, path)).lower()
        if (not safe_path.endswith(".html") and not safe_path.endswith(".css")
                and not safe_path.endswith(".js") and not safe_path.endswith(".png") and not safe_path.endswith(".svg")
                and not safe_path.endswith(".jpg") and not safe_path.endswith(".otf") and not safe_path.endswith(".ico")
                and not safe_path.endswith(".webp") and not safe_path.endswith(".mustache")
        ):
            logger.warn(f"WE ARE UNDER ATTACK!\n * non-web file access blocked: {safe_path!r}")
            abort(403)
        if ".env" in safe_path:
            logger.warn(f"WE ARE UNDER ATTACK!\n * .env file access blocked\n"
                        " * THIS MESSAGE REVEALS THAT ANOTHER LAYER OF PROTECTION WERE BYPASSED)")
            abort(403)
        if "env" in safe_path:
            logger.warn(f"WE ARE UNDER ATTACK!\n * file access blocked because it contains `env` in its name\n"
                        " * THIS MESSAGE REVEALS THAT TWO MORE LAYERS OF PROTECTION WERE BYPASSED)")
            abort(403)
        try:
            return send_from_directory(static, path)
        except Exception as e:
            print(e)
            logger.info(f"Path does not exist (likely an external resource): {path!r}")
            return ""

    @app.errorhandler(500)
    def internal_error(e):
        logger.error(str(e))
        if isinstance(e, HTTPException):
            response = jsonify(error=e.description or str(e))
            response.status_code = e.code or 500
            return response
        return jsonify(error="Internal server error\nThis is not shown here for data protection, but the administrator will be notified with specifics, which may include user name and model card contents."), 500

    @app.errorhandler(Exception)
    def handle_unexpected_exception(e):
        if not isinstance(e, Forbidden) and not isinstance(e, NotFound) and not isinstance(e, Unauthorized): traceback.print_exc()
        logger.error(str(e))
        if isinstance(e, HTTPException):
            response = jsonify(error=e.description or str(e))
            response.status_code = e.code or 500
            return response
        return jsonify(error="Unexpected server error\nThis is not shown here for data protection, but the administrator will be notified with specifics, which may include user name and model card contents."), 500

    @app.route(domain_prefix+"/", methods=['GET'])
    def get_index():
        return redirect(redirect_index, code=307)

    @app.route("/", methods=['GET'])
    def get_index_no_prefix():
        return redirect(domain_prefix+'/'+redirect_index, code=307)

    @app.route(domain_prefix+'/users', methods=['GET'])
    @users.require_auth(token2expiration)
    def admin_dashboard(token: str):
        def fetch_cards(cursor, owner, WHERE="user=?"):
            # TODO: return only fields relevant to the frontend here (progress: removed overview)
            cursor.execute(f"""
                SELECT id, title, user, desc, quality, timestamp, overview__type, overview__task, overview__date, report_count, performance__energy_consumption
                FROM cards
                WHERE {WHERE}
                """,
            (owner,))
            rows = cursor.fetchall()
            added_ids = set()
            results = []
            for row in rows:
                if row[0] in added_ids: continue
                added_ids.add(row[0])
                quality = float(row[4]) if row[4] else 0
                timestamp = int(row[5]) if row[5] else 0
                overview_type = row[6]
                overview_task = row[7]
                overview_date = row[8]
                report_count  = row[9]
                energy  = row[10]
                with card_cache_lock:
                    card = card_cache.get(row[0], None)
                is_working = bool(card and card.check_completion())
                results.append({"id": row[0], "name": row[1], "creator": row[2], "desc": row[3], "quality": quality, "energy": energy,
                                "type": overview_type, "task": overview_task,
                                "date": overview_date, "report_count": report_count, "working": is_working})
            return results

        with auth_lock: creator = token2user.get(token, "")
        cursor = conn.conn.cursor()
        if creator != admin_username:
            cursor.execute("SELECT username, email FROM users WHERE username = ?", (creator,))
            row = cursor.fetchone()
            if not row: abort(404, description="User not found")
            return jsonify({"users": [{"username": row[0], "email": row[1]}], "pending": [], "cards": fetch_cards(cursor, creator)})
        def fetch_all_users(table_name: str):
            cursor.execute(f"SELECT username, email FROM {table_name}")
            rows = [{"username": u, "email": e} for u, e in cursor.fetchall()]
            return rows
        with monitor.lock:
            return jsonify({"users": fetch_all_users("users"), "pending": fetch_all_users("pending_users"), "resources": monitor.unsafe_status(), "cards": fetch_cards(cursor, creator), "reported": fetch_cards(cursor, creator, "user<>? AND report_count<>0")})

    @app.route(domain_prefix+'/users/<string:username>', methods=['DELETE'])
    @users.require_admin(token2expiration, token2user, admin_username)
    def delete_user(username, token: str):
        if username == admin_username: abort(403, "You are not allowed to delete the administrator account. To remove this account, first restart the service with different administrator credentials.")
        deleted = False
        for table_name in ['users', 'pending_users']:
            cur = conn.conn.execute(f"DELETE FROM {table_name} WHERE username = ?", (username,))
            if cur.rowcount: deleted = True
            conn.conn.commit()
        if not deleted: abort(404, description="User not found")
        logger.warn(username+" - deleted")
        return jsonify({"deleted": username})

    @app.route(domain_prefix + "/update_password", methods=["POST"])
    @users.require_auth(token2expiration)
    def update_password(token: str):
        data = request.get_json()
        new_password = data.get("password", "")
        if not new_password: abort(400, description="Missing new password")
        with auth_lock: username = token2user.get(token)
        if not username: abort(401, description="Invalid session")
        if username == admin_username: abort(403, description="Administrator password cannot be modified via API")
        row = conn.find_user("users", username)
        if not row: abort(404, description="User not found or has been deleted")
        new_hash = users.hash_password(new_password)
        cursor = conn.conn.cursor()
        cursor.execute("UPDATE users SET password=? WHERE username=?", (new_hash, username))
        conn.conn.commit()
        with auth_lock:
            for t, u in list(token2user.items()):
                if u == username: token2user.pop(t, None);token2expiration.pop(t, None)
            new_token = secrets.token_urlsafe(32)
            token2user[new_token] = username
            token2expiration[new_token] = time.monotonic() + token_expiration_secs
        logger.info("password updated and token rotated", user=username)
        return jsonify({"token": new_token, "expires_in": token_expiration_secs})

    @app.route(domain_prefix+'/users/<string:username>/accept', methods=['POST'])
    @users.require_admin(token2expiration, token2user, admin_username)
    def promote_user(username, token: str):
        cursor = conn.conn.cursor()
        cursor.execute("SELECT username, email, password FROM pending_users WHERE username = ?",(username,))
        row = cursor.fetchone()
        if not row: abort(404, description="Pending user not found")
        cursor.execute("INSERT INTO users (username, email, password) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = ?)",(row[0], row[1], row[2], row[0]))
        cursor.execute("DELETE FROM pending_users WHERE username = ?",(username,))
        conn.conn.commit()
        return jsonify({"promoted": username})

    @app.route(domain_prefix+"/register", methods=["POST"])
    def register_user():
        # we accept registration requests from the same user
        data = request.get_json()
        username = data.get("username", "")
        email = data.get("email", "")
        password = data.get("password", "") # EMPTY PASSWORD ALWAYS FAILS AT LOGING IN - USERS NEED TO SET IT UP
        username = username.replace("<", "&lt;")
        if len(username) > 64: return "Username is too long.", 400
        if not username: return "Missing username.", 400
        if not email and email_verification: return "Missing email.", 400
        if not password and not email_verification: return "Missing password. Email-based login has not been enabled for this server.", 409
        existing_user = conn.find_user('users', username)
        if existing_user:
            if existing_user[1]!=email: return "This username is associated with a different email.", 409
            if password: return "You have already registered.", 409
            if not email_verification: return "Missing password. Email-based login has not been enabled for this server.", 409 # redundant check
            # otherwise continue with normal email verification, which REQUIRES a pending user
        pending = conn.find_user('pending_users', username)
        if not pending: conn.insert_user('pending_users', username, email, password)
        elif pending[1]!=email: return "This username has already made a login request with a different email.", 409
        if email_verification:
            if password: return "This server uses email-based login. For safety, passwords can only be set after logging in.", 409
            token = secrets.token_urlsafe(32)
            with auth_lock: verification_tokens[token] = (username, time.monotonic() + token_expiration_secs)
            try:
                validate_email(email, check_deliverability=False)
            except EmailNotValidError:
                return "The email you provided is not a valid email address.", 404
            if not email_verification.send_email(
                email,
                "Email verification for Trustworthy AI (TrAI)",
                "Visit the link below to login with username: "+username
                +"\nThis link works only once. You can set up password-based access from your account page.\n\n"
                +url_for("verify_user", token=token, _external=True)
            ):
                return jsonify({"status": "pending verification"}), 201
            return jsonify({"status": "pending verification"}), 201
        return jsonify({"status": "pending approval"}), 201

    @app.route(domain_prefix + "/verify/<string:token>", methods=["GET"])
    def verify_user(token):
        with auth_lock: entry = verification_tokens.get(token)
        if not entry: abort(400, description="You have already logged in with this verification token, or it has expired")
        username, expiry = entry
        del verification_tokens[token]
        if time.monotonic() > expiry:
            abort(400, description="Token expired")
        cursor = conn.conn.cursor()
        cursor.execute("SELECT username, email, password FROM pending_users WHERE username = ?", (username,))
        row = cursor.fetchone()
        if not row: abort(404, description="Pending user not found")
        cursor.execute("INSERT INTO users (username, email, password) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = ?)", (row[0], row[1], row[2], row[0]))
        cursor.execute("DELETE FROM pending_users WHERE username = ?", (username,))
        conn.conn.commit()
        with auth_lock:
            auth_token = secrets.token_urlsafe(32)
            token2expiration[auth_token] = time.monotonic() + token_expiration_secs
            token2user[auth_token] = username
            logger.info("verified and logged in", user=username)
        return redirect(domain_prefix+"/"+redirect_index+"?token="+auth_token)

    @app.route(domain_prefix+"/ping", methods=["GET"])
    def ping():
        auth = request.headers.get("Authorization", "")
        if third_party_auth and auth.startswith("ThirdPartyBearer "):
            parts = auth.strip().split()
            if len(parts) != 2: return ""
            payload = third_party_auth.validate_token(parts[1])

            if not payload: return ""
            if not payload.get("email_verified"): return ""
            username = payload.get("preferred_username")
            email = payload.get("email")
            if not username: abort(401, description="Invalid cookie payload")
            with auth_lock: token = secrets.token_urlsafe(32)
            third_party_auth.register_token(token, username, email)
            with auth_lock:
                token2expiration[token] = time.monotonic() + token_expiration_secs
                user = token2user.get(token, "unknown")
                runs = user2agent_use.get(user, 0)
                notifications = ""
                if runs: notifications += f" - {runs}/{max_agents_per_user} agents"
                return jsonify({"token": token, "expires_in": token_expiration_secs, "username": user, "notifications": notifications, "admin": users==admin_username})

        if not auth.startswith("Bearer "): return ""
        parts = auth.strip().split()
        if len(parts) != 2: return ""
        with auth_lock:
            token = parts[1]
            expiry = token2expiration.get(token)
            if not expiry or time.monotonic() > expiry:
                token2expiration.pop(token, None)
                token2user.pop(token, None)
                return ""
            token2expiration[token] = time.monotonic() + token_expiration_secs
            user = token2user.get(token, "unknown")
            runs = user2agent_use.get(user, 0)
            notifications = ""
            if runs: notifications += f" - {runs}/{max_agents_per_user} agents"
            return jsonify({"token": token, "expires_in": token_expiration_secs, "username": user, "notifications": notifications, "admin": user==admin_username})

    @app.route(domain_prefix+"/login", methods=["POST"])
    def login_user():
        data = request.get_json()
        username = data.get("username", "")
        password = data.get("password", "") # extra important to reject empty passwords because third-party users are assigned those
        if not username: abort(401, description="Invalid credentials - missing username")
        if not password: abort(401, description="Invalid credentials - missing password")
        with auth_lock:
            if username == admin_username:
                if password != admin_password: abort(401, description=f"Invalid credentials - wrong username {username} or password")
                token = secrets.token_urlsafe(32)
                token2expiration[token] = time.monotonic() + token_expiration_secs
                token2user[token] = username
                logger.warn("logged in as administrator", user=username)
                return jsonify({"token": token, "admin": True, "expires_in": token_expiration_secs})
        row = conn.find_user('users', username)
        if not row: abort(401, description=f"Invalid credentials - wrong username {username} or password")
        stored_hash = row[2]
        if not users.verify_password(password, stored_hash): abort(401, description=f"Invalid credentials - wrong username {username} or password")
        with auth_lock:
            token = secrets.token_urlsafe(32)
            token2expiration[token] = time.monotonic() + token_expiration_secs
            token2user[token] = username
        logger.info("logged in", user=username)
        return jsonify({"token": token, "admin": False, "expires_in": token_expiration_secs})

    @app.route(domain_prefix+'/cards', methods=['POST'])
    def get_cards():
        data = request.get_json() or {}
        query = data.get('query', '')
        query = re.sub(r'\s+', ' ', query).strip().lower()
        query = re.sub(r'[^a-z0-9_\-\s]', '', query)

        page = min(1,max(int(data.get('page', 1)), 1))
        page_size = min(100, max(int(data.get('page_size', 50)), 1))
        owner = data.get("user", "").strip().lower()
        owner = [owner] if owner else []
        if data.get('drafts', False):
            desc_filter_simpler = ""
            desc_filter = ""
        else:
            desc_filter_simpler = "AND desc<>''"
            desc_filter = "AND cards.desc<>''"

        def sanitize_for_fts(s: str) -> str:
            s = s.strip().lower()
            s = re.sub(r'[^a-z0-9\s]', ' ', s)
            s = re.sub(r'\s+', ' ', s)
            return s

        quality_limits = float(data.get("info", 0))/100.0 # FLOAT CAST IS MANDATORY TO AVOID INJECTION
        placeholders = ','.join(['?'] * len(owner))
        # the commented filters are VULNERABLE TO SQL INJECTION and therefore we properly create ?-based argument parsing
        type_list = data.get('type', [])
        task_list = data.get('task', [])
        if isinstance(type_list, str): type_list = [type_list]
        if isinstance(task_list, str): task_list = [task_list]
        type_filter = f"AND cards.overview__type IN ("+",".join("?" for _ in type_list)+")" if type_list else ""
        task_filter = f"AND cards.overview__task IN ("+",".join("?" for _ in task_list)+")" if task_list else ""
        safe_argument_list = list() # order and positioning matters
        if type_list: safe_argument_list.extend(type_list)
        if task_list: safe_argument_list.extend(task_list)
        owner = " ".join(owner)
        query = query.strip()

        cursor = conn.conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM cards")
        total = int(cursor.fetchone()[0])
        can_reuse_cache = not(query or type_list or task_list or quality_limits or owner)
        if can_reuse_cache and (last_front_page_data["total"]==total) and (time.monotonic()<last_front_page_data["time"]+300): # refresh every 5 minutes, or if there are new cards
            return last_front_page_data["jsonified"]
        num_pages = (total + page_size - 1) // page_size
        offset = (page - 1) * page_size
        if len(query) >= 3 and owner:
            cursor.execute(
                f"""
                SELECT
                    cards.id,
                    cards.title,
                    cards.user,
                    cards.desc,
                    cards.quality,
                    cards.timestamp,
                    cards.overview__description,
                    cards.overview__type, 
                    cards.overview__task,
                    cards.overview__date,
                    cards.performance__energy_consumption,
                    bm25(cards_fts) AS rank
                FROM cards_fts
                JOIN cards ON cards_fts.rowid = cards.id
                WHERE cards_fts MATCH ?
                  AND LOWER(cards.user) IN ({placeholders})
                  AND cards.quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  AND bm25(cards_fts) < 50
                  {desc_filter}

                UNION ALL

                SELECT
                    cards.id,
                    cards.title,
                    cards.user,
                    cards.desc,
                    cards.quality,
                    cards.timestamp,
                    cards.overview__description,
                    cards.overview__type, 
                    cards.overview__task,
                    cards.overview__date,
                    cards.performance__energy_consumption,
                    9999 AS rank   -- fallback rank for LIKE matches
                FROM cards
                WHERE LOWER(cards.title) LIKE ?
                  AND LOWER(cards.user) IN ({placeholders})
                  AND cards.quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  {desc_filter}

                ORDER BY rank ASC
                LIMIT ? OFFSET ?
                """,
                (sanitize_for_fts(query), owner,*safe_argument_list, f"%{query.lower()}%", owner, *safe_argument_list, page_size, offset)
            )

        elif len(query) >= 3:
            cursor.execute(
                f"""
                SELECT
                    cards.id,
                    cards.title,
                    cards.user,
                    cards.desc,
                    cards.quality,
                    cards.timestamp,
                    cards.overview__description,
                    cards.overview__type, 
                    cards.overview__task,
                    cards.overview__date,
                    cards.performance__energy_consumption,
                    bm25(cards_fts) AS rank
                FROM cards_fts
                JOIN cards ON cards_fts.rowid = cards.id
                WHERE cards_fts MATCH ?
                  AND bm25(cards_fts) < 10
                  AND cards.quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  {desc_filter}

                UNION ALL

                SELECT
                    cards.id,
                    cards.title,
                    cards.user,
                    cards.desc,
                    cards.quality,
                    cards.timestamp,
                    cards.overview__description,
                    cards.overview__type, 
                    cards.overview__task,
                    cards.overview__date,
                    cards.performance__energy_consumption,
                    9999 AS rank
                FROM cards
                WHERE LOWER(cards.title) LIKE ?
                  AND cards.quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  {desc_filter}

                ORDER BY rank ASC
                LIMIT ? OFFSET ?
                """,
                (sanitize_for_fts(query),*safe_argument_list, f"%{query.lower()}%", *safe_argument_list, page_size, offset)
            )

        elif query and owner:
            cursor.execute(
                f"""
                SELECT id, title, user, desc, quality, timestamp, overview__description, overview__type, overview__task, overview__date, performance__energy_consumption
                FROM cards
                WHERE LOWER(title) LIKE ?
                  AND LOWER(user) IN ({placeholders})
                  AND quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  {desc_filter_simpler}
                ORDER BY id
                LIMIT ? OFFSET ?
                """,
                (f"%{query.lower()}%", owner, *safe_argument_list, page_size, offset)
            )
        elif query:
            cursor.execute(
                f"""
                SELECT id, title, user, desc, quality, timestamp, overview__description, overview__type, overview__task, overview__date, performance__energy_consumption
                FROM cards
                WHERE LOWER(title) LIKE ?
                  AND quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  {desc_filter_simpler}
                ORDER BY id
                LIMIT ? OFFSET ?
                """,
                (f"%{query.lower()}%", *safe_argument_list, page_size, offset)
            )
        elif owner:
            cursor.execute(
                f"""
                SELECT id, title, user, desc, quality, timestamp, overview__description, overview__type, overview__task, overview__date, performance__energy_consumption
                FROM cards
                WHERE LOWER(user) IN ({placeholders})
                  AND quality >= {quality_limits}
                  {type_filter}
                  {task_filter}
                  {desc_filter_simpler}
                ORDER BY id
                LIMIT ? OFFSET ?
                """,
                (owner, *safe_argument_list, page_size, offset)
            )
        else:
            cursor.execute(
                f"""
                SELECT id, title, user, desc, quality, timestamp, overview__description, overview__type, overview__task, overview__date, performance__energy_consumption
                FROM cards
                WHERE quality >= {quality_limits}
                {type_filter}
                {task_filter}
                {desc_filter_simpler}
                ORDER BY quality DESC, id ASC
                LIMIT ? OFFSET ?
                """,
                (*safe_argument_list, page_size, offset)
            )
        rows = cursor.fetchall()
        added_ids = set()
        results = []
        for row in rows:
            if row[0] in added_ids: continue
            added_ids.add(row[0])
            quality = float(row[4])
            timestamp = int(row[5])
            overview = row[6]
            if len(overview)>120: overview = overview[:(120-3)]+"..."
            if "<img" in overview: overview = ""
            overview = overview.replace("#","").replace("**","").strip()
            overview_type = row[7]
            overview_task = row[8]
            overview_date = row[9]
            energy = row[10]
            results.append({"id": row[0], "name": row[1], "creator": row[2], "desc": row[3], "quality": quality, "description": overview, "type": overview_type, "task": overview_task, "date": overview_date, "energy": energy})
        jsonified = jsonify({"results": results, "pages": num_pages, "total": total})
        if can_reuse_cache:
            last_front_page_data["jsonified"] = jsonified
            last_front_page_data["total"] = total
            last_front_page_data["time"] = time.monotonic()
            logger.info("refreshed index cache for empty search")
        return jsonified

    @app.route(domain_prefix + '/card/<int:card_id>/ask', methods=['POST'])
    def ask_card(card_id: int):
        data = request.get_json()
        question = data.get("question", "")
        assert question, "No question provided."
        card_entry = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        with card_entry: question_id = card_entry.chat_ask(question, feature_extractor, logger, jobs_tracker)
        return jsonify({"id": question_id,})

    @app.route(domain_prefix + '/card/<int:card_id>/ask/<int:question_id>', methods=['POST'])
    def reply_card(card_id: int, question_id: int):
        card_entry = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        completing = card_entry.check_completion()
        if completing: return jsonify({"id": question_id, "answer": "...", "isfinal": False})
        with card_entry: isdone, answer = card_entry.chat_reply(question_id)
        return jsonify({"id": question_id, "answer": answer, "isfinal": isdone})

    @app.route(domain_prefix+'/card/<int:card_id>/clone', methods=['POST'])
    @users.require_auth(token2expiration)
    def clone_card(card_id, token: str):
        parent_id = card_id
        with auth_lock: creator = token2user.get(token, "")
        card = ModelCardEntry(ModelCard(), creator, conn)
        parent_card = find_card(card_id)
        with exists(parent_card, "Model card does not exist or has been deleted.") as src_card:
            try: card.card.data.assign(src_card.data)
            except AssertionError as e:
                logger.warn("Assertion error: " + str(e))
                abort(500, description=str(e))
            except Exception as e:
                logger.warn("Exception: " + str(e))
                abort(500, description=str(e))
        flattened = card.card.data.flatten()
        columns = list(flattened.keys())
        cursor = conn.conn.cursor()
        cursor.execute(
            f'''INSERT INTO cards (user, desc, {','.join(columns)}) VALUES (?,?, {",".join(["?"] * len(columns))})''',
            [creator, ""] + [flattened[key] for key in columns])
        conn.conn.commit()
        card_id = cursor.lastrowid
        card.card_id = card_id
        conn.create_card_relation(parent_id=parent_id, child_id=card_id, message="")
        #conn.create_card_relation(parent_id=card_id, child_id=parent_id, message="Original")
        parent_card.commit_card(edit_message=None)
        card.card.overview.version = ""
        card.commit_card(edit_message="Clone")
        with card_cache_lock: card_cache[card_id] = card
        logger.info("cloned a card", user=creator)
        return jsonify(card_id), 201

    @app.route(domain_prefix+'/importFromTraiCard/<int:src_id>/<int:card_id>', methods=['POST'])
    @users.require_auth(token2expiration)
    def import_from_trai_card(src_id, card_id, token: str):
        with auth_lock: creator = token2user.get(token, "")
        try:
            card = find_card(card_id)
            src_card = find_card(src_id)
        except:
            abort(404, 'Model card does not exist or has been deleted.')
        with exists(src_card, "Model card does not exist or has been deleted.") as _src_card:
            if not _src_card.data.overview.version and src_card.creator != creator:
                abort(403, 'Access Denied. The model card is not open to the public.')
            with exists(card, "Model card does not exist or has been deleted.") as _card:
                try: _card.data.assign(_src_card.data)
                except AssertionError as e:
                    logger.warn("Assertion error: " + str(e))
                    abort(500, description=str(e))
                except Exception as e:
                    logger.warn("Exception: " + str(e))
                    abort(500, description=str(e))
        flattened = card.card.data.flatten()
        columns = list(flattened.keys())
        cursor = conn.conn.cursor()
        cursor.execute(
            f'''UPDATE cards
                SET {','.join(f"{column} = ?" for column in columns)}
                WHERE id = ?''',
            [flattened[key] for key in columns] + [card_id]
        )
        conn.conn.commit()
        return jsonify(card_id), 201
    
    @app.route(domain_prefix+'/assistants', methods=['GET'])
    @users.require_auth(token2expiration)
    def get_assistants(token: str):
        return jsonify([{"name": key, "desc": value.description} for key, value in assistants.items()])

    @app.route(domain_prefix+'/banner/<int:card_id>', methods=['GET'])
    def get_banner(card_id: int):
        url = url_for("get_banner_raw", card_id=card_id, _external=True, _scheme=request.scheme)
        banner = f"""<iframe frameborder="0" src="{url}" width="500" height="300">
<a href="{url}" target="_blank">Trai model card.</a></iframe>"""
        escaped_banner = banner.replace("<","&lt;").replace(">","&gt;")
        return f"""
        <div>
        {banner}
        </div>
        To display the above banner in your website, copy the following:<br>
        <pre>{escaped_banner}</pre>
        """
    @app.route(domain_prefix+'/banner/raw/<int:card_id>', methods=['GET'])
    def get_banner_raw(card_id: int):
        found = find_card(card_id)
        found_card = exists(found, "Model card does not exist, has been made private, or has been deleted.")
        card = found_card.card
        version = exists(card.overview.version, "Model card does not exist, has been made private, or has been deleted.")
        creator = card.overview.creator
        if creator: creator = "from "+creator
        creator = "- "+creator+"  uploaded by "+found_card.creator
        overview = card.overview.description
        # TODO: the next sline is an utter hack - I don't know how to do it properly
        url = url_for("get_banner_raw", card_id=card_id, _external=True).replace("/banner/raw/","/model_card.html?id=")
        if "<img" in overview: overview = ""
        if len(overview) > 120: overview = overview[:(120 - 3)] + "..."
        return f"""<div style="background: var(--aicode-primary);color: var(--text-primary);padding:10px 10px;border-radius:8px"><a href="{url}" target="_blank"><b style="color:#79CFDC;font-size:1.2rem">{card.title} <span style="color:var(--yellow-primary);float:right">{card.quality()*100:.0f}% info</span></b></a><br>{version} {creator}<br><p style="color:#7c7c7c">{overview}</p></div>"""

    @app.route(domain_prefix+'/card/<int:card_id>', methods=['GET'])
    def get_card(card_id):
        found = find_card(card_id)
        card = exists(found, "Model card does not exist or has been deleted.").card
        return jsonify(converters.dict2dynamic(card.data, {"title"})
                       |{"description": card.summary(), "message": found.message, "quality": card.quality(), "energy": card.energy(), "creator": found.creator})

    @app.route(domain_prefix+'/card/history/<int:card_id>', methods=['GET'])
    def get_card_history(card_id):
        found = find_card(card_id)
        return jsonify({"history": found.history()})

    @app.route(domain_prefix+'/card/simple/<int:card_id>', methods=['GET'])
    def get_card_simple(card_id):
        found = find_card(card_id)
        card = exists(found, "Model card does not exist or has been deleted.").card
        return jsonify(converters.dict2dynamic({"simple": card.get_simple_fields()}, dict())
                       |{"description": card.summary(), "message": found.message, "quality": card.quality(), "creator": found.creator})

    @app.route(domain_prefix+'/card/<int:card_id>/locked', methods=['GET'])
    def get_card_locked_status(card_id):
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        return jsonify(card.check_completion())

    @app.route(domain_prefix+'/card/<int:card_id>/title', methods=['GET'])
    def get_card_title(card_id):
        with exists(find_card(card_id), "Model card does not exist or has been deleted.") as card:
            return jsonify(card.title)

    @app.route(domain_prefix+'/card/<int:card_id>/title', methods=['PUT'])
    @users.require_auth(token2expiration)
    def set_card_title(card_id, token: str):
        with auth_lock: creator = token2user.get(token, None)
        found = find_card(card_id)
        with exists(found, "Model card does not exist or has been deleted.") as card:
            if creator != found.creator: abort(403, "Only the card's creator can edit it.")
            json_data = request.get_json()
            exists(isinstance(json_data, str), "Can only send string data to update model card titles.")
            card.data['title'].set(json_data)
            return jsonify(card.data['title'])

    @app.route(domain_prefix+'/card/<int:card_id>/report', methods=['POST'])
    @users.require_auth(token2expiration)
    def report_card(card_id, token: str):
        with auth_lock: creator = token2user.get(token, None)
        found = find_card(card_id)
        with exists(found, "Model card does not exist or has been deleted.") as card:
            if creator == found.creator: abort(403, "The card's creator cannot report it.")
            json_data = request.get_json() # this is the description
            exists(isinstance(json_data, str), "Can only send string data to report model cards.")
            exists(len(json_data)<=180, "The reason why you report a card should be at most 180 characters long. Example report: 'This card contains inappropriate language in overview/description.'")
            with report_lock:
                last_report = user2last_report.get(creator, None)
                if last_report and time.monotonic() < last_report and creator!=admin_username: abort(403, description=f"You cannot submit reports within {int(round(report_spacing_secs/60))} minutes of each other.")
                cursor = conn.conn.cursor()
                cursor.execute("INSERT INTO reports (card_id, message) VALUES (?,?)", [card_id, json_data])
                conn.conn.commit()
                user2last_report[creator] = time.monotonic()+report_spacing_secs
            logger.info(f"someone reported card {card_id}")
            return jsonify(card.data['title'])

    @app.route(domain_prefix+'/reports/<int:card_id>', methods=['GET'])
    @users.require_auth(token2expiration)
    def get_card_reports(card_id, token: str):
        with auth_lock: creator = token2user.get(token, None)
        found = find_card(card_id)
        with exists(found, "Model card does not exist or has been deleted.") as card:
            if creator!=found.creator and creator!=admin_username: abort(403, "Only the card's creator or an admin can view reports.")
        with report_lock:
            cursor = conn.conn.cursor()
            cursor.execute("SELECT message FROM reports WHERE reports.card_id = ?", (card_id,))
            rows = cursor.fetchall()
        return jsonify(rows)

    @app.route(domain_prefix+'/reports/<int:card_id>', methods=['DELETE'])
    @users.require_auth(token2expiration)
    def resolve_card_reports(card_id, token: str):
        with auth_lock: creator = token2user.get(token, None)
        if creator != admin_username: abort(403, "The card's creator cannot clear reports.")
        with report_lock:
            cursor = conn.conn.cursor()
            cursor.execute("DELETE FROM reports WHERE reports.card_id = ?", (card_id,))
            conn.conn.commit()
        logger.warn(f"all reports have been resolved for {card_id}", user=admin_username)
        return '', 204

    @app.route(domain_prefix+'/card/fields', methods=['GET'])
    def get_card_fields():
        return jsonify([key for key, value in empty_card.data.items() if isinstance(value, dict)])

    @app.route(domain_prefix+'/card/fields/<string:field_name>', methods=['GET'])
    def get_card_field_names(field_name):
        fields = empty_card.data
        field = exists(fields.get(field_name, None), f"Field '{field_name}' does not exist.")
        exists(isinstance(field, dict), f"Field '{field_name}' does not have data entries.")
        return jsonify(list(field.keys()))

    @app.route(domain_prefix+'/card/<int:card_id>/<string:field_name>/<string:data_name>', methods=['GET'])
    def get_card_field(card_id, field_name, data_name):
        with exists(find_card(card_id), "Model card does not exist or has been deleted.") as card:
            field = exists(card.data.get(field_name, None), "Invalid field name. Candidates: " + ','.join(card.data.keys()))
            data = field.get(data_name)
            if data is None: abort(404, description=f"Invalid data name {data_name}. Candidates: " + ','.join(field.keys()))
            return jsonify(data)

    @app.route(domain_prefix+'/card/<int:card_id>/<string:field_name>/<string:data_name>', methods=['PUT'])
    @users.require_auth(token2expiration)
    def set_card_field(card_id, field_name, data_name, token: str):
        with auth_lock: creator = token2user.get(token, None)
        found = find_card(card_id)
        with exists(found, "Model card does not exist or has been deleted.") as card:
            json_data = request.get_json()
            exists(isinstance(json_data, dict), "Can only send a dict of data and message update model card fields.")
            if creator != found.creator:
                if creator==admin_username and field_name=="overview" and data_name=="version" and json_data.get("value")=="":
                    # THE ADMINISTRATOR CAN UNPUBLISH ANYTHING, THOUGH THE INTERFACE FOCUSES ONLY ON REPORTED
                    # STUFF, BECAUSE IT'S MORE TRACTABLE AS AN INTERFACE AND THE ADMIN CAN REPORT THEM FIRST
                    # AND UNPUBLISH FROM THE ADMIN CONSOLE - THE REPORT MESSAGE CAN BE ADDED THERE
                    # WE JUST PROVIDE AN EXPLICIT MESSAGE HERE TO KNOW THAT REPORTS ARE INITIATED BY THE
                    # ADMIN, TO AVOID USER CONFUSION OF WHY THIS HAPPENED
                    with report_lock:
                        cursor = conn.conn.cursor()
                        cursor.execute(f'''INSERT INTO reports (card_id, message) VALUES (?,?)''', [card_id, json_data.get("message", "Edited")+" by the administrator. This is a tacit acknowledgemenet that actions should be taken to address at least one of the resolved items."])
                        conn.conn.commit()
                        user2last_report[creator] = time.monotonic() + report_spacing_secs
                    logger.warn(f"Forcefully unpublished card with report notifications {card_id}", user=admin_username)
                else: abort(403, "Only the card's creator can edit it. Admins may also explicitly remove its version to unpublish.")
            field = exists(card.data.get(field_name, None), "Invalid field name. Candidates: " + ','.join(card.data.keys()))
            data = field.get(data_name)
            if data is None: abort(404, description=f"Invalid data name {data_name}. Candidates: " + ','.join(field.keys()))
            data.set(json_data.get("value", ""))
            found.commit_card(json_data.get("message", "Edited"))
            return jsonify(data.get())  # do not return json_data directly, as setting the value may format it

    @app.route(domain_prefix+'/card/<int:card_id>', methods=['DELETE'])
    @users.require_auth(token2expiration)
    def delete_card(card_id, token: str):
        with auth_lock: creator = token2user.get(token, None)
        card_entry = find_card(card_id)
        if creator != card_entry.creator and creator!=admin_username: abort(403, "Only the card's creator or an admin can delete it.")
        with exists(card_entry, "Model card does not exist or has been deleted.") as card:
            cursor = conn.conn.cursor()
            cursor.execute("DELETE FROM cards WHERE id = ?", (card_id,))
            conn.conn.commit()
            with card_cache_lock: del card_cache[card_id]
            logger.info("deleted a card", user=creator)
            return '', 204

    @app.route(domain_prefix+'/card/<int:card_id>', methods=['PUT'])
    @users.require_auth(token2expiration)
    def update_card(card_id, token: str):
        card_entry = find_card(card_id)
        with auth_lock: creator = token2user.get(token, None)
        if creator != card_entry.creator: abort(403, "Only the card's creator can edit it.")
        json_data = request.get_json()
        with exists(card_entry, "Model card does not exist or has been deleted.") as card:
            try:
                assignable = converters.dynamic2dict(json_data, {"title"})
                card.data.assign(assignable)
                card.data.validate_integrity()
                card_entry.commit_card()
            except AssertionError as e: abort(404, "Wrong data: "+str(e))
            except Exception as e: abort(404, "Wrong data: "+str(e))
            logger.info("updated a card", user=creator)
            return jsonify(converters.dict2dynamic(card.data, {"title"})
                           |{"description": card.summary(), "quality": card.quality(), "energy": card.energy(), "creator": card_entry.creator})

    @app.route(domain_prefix + '/card/simple/<int:card_id>', methods=['PUT'])
    @users.require_auth(token2expiration)
    def update_card_simple(card_id, token: str):
        card_entry = find_card(card_id)
        with auth_lock:
            creator = token2user.get(token, None)
        if creator != card_entry.creator: abort(403, "Only the card's creator can edit it.")
        json_data = request.get_json()
        with exists(card_entry, "Model card does not exist or has been deleted.") as card:
            try:
                assignable = converters.dynamic2dict(json_data, {"title"})
                assert "simple" in assignable, "Invalid request: did not pack data into a 'simple' entry"
                card.set_simple_fields(assignable["simple"])
                card.data.validate_integrity()
                card_entry.commit_card()
            except AssertionError as e:
                abort(404, "Wrong data: " + str(e))
            except Exception as e:
                abort(404, "Wrong data: " + str(e))
            logger.info("updated a card/simple", user=creator)
            return jsonify(converters.dict2dynamic(card.data, {"title"})
                           | {"description": card.summary(), "quality": card.quality(), "energy": card.energy(),
                              "creator": card_entry.creator})

    @app.route(domain_prefix+'/card', methods=['POST'])
    @users.require_auth(token2expiration)
    def create_card(token: str):
        json_data = request.get_json()
        with auth_lock: creator = token2user.get(token, "")
        card = ModelCardEntry(ModelCard(), creator, conn)
        if json_data:
            try: card.card.data.assign(converters.dynamic2dict(json_data, {"title"}))
            except AssertionError as e:
                logger.warn("Assertion error: "+str(e))
                abort(500, description=str(e))
            except Exception as e:
                logger.warn("Exception: "+str(e))
                abort(500, description=str(e))
        flattened = card.card.data.flatten()
        columns = list(flattened.keys())
        cursor = conn.conn.cursor()
        cursor.execute(f'''INSERT INTO cards (user, desc, {','.join(columns)}) VALUES (?,?, {",".join(["?"] * len(columns))})''',
                       [creator, ""] + [flattened[key] for key in columns])
        conn.conn.commit()
        card_id = cursor.lastrowid
        card.card_id = card_id
        with card_cache_lock:
            card_cache[card_id] = card
        logger.info("created a card", user=creator)
        return jsonify(card_id), 201

    def trigger_on_agent_end(creator):
        def trigger():
            with auth_lock:
                runs = user2agent_use.get(creator, 0)
                user2agent_use[creator] = max(runs-1, 0) # defensive against bugs
        return trigger

    @app.route(domain_prefix+'/assistant/<string:assistant_type>/complete/<int:card_id>', methods=['POST'])
    @users.require_auth(token2expiration)
    def autocomplete_card(card_id: int, assistant_type: str, token: str):
        assistant = exists(assistants.get(assistant_type, None), "Assistant not available")
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        with auth_lock:
            creator = token2user.get(token, None)
            if creator != card.creator: abort(403, "Only the card's creator can import information.")
            runs = user2agent_use.get(creator, 0)
            if runs>=max_agents_per_user: abort(403, f"You are running too many agents aleady ({max_agents_per_user}). Please wait for one to finish first.")
        if 'file' in request.files:
            uploaded_file = request.files['file']
            exists(uploaded_file.filename != "", "Empty file uploaded")
            ext = pathlib.Path(uploaded_file.filename).suffix
            file_bytes = uploaded_file.read()
            json_data = {"data_type": ext, "bytes": file_bytes}
        else:
            json_data = request.get_json()
            exists(json_data.get("type", "")=="url", "Import got unexpected type")
            exists(isinstance(json_data.get('payload', False), str), "Import requires a payload")
            json_data = {"data_type": "url", "url": json_data["payload"]}
        status = card.autocomplete(json_data, assistant, logger, jobs_tracker, trigger_on_agent_end(creator))
        with auth_lock:
            user2agent_use[creator] = runs + 1
        logger.info(f"requested card {card_id} imported from {assistant_type}", user=creator)
        return jsonify(status)

    @app.route(domain_prefix+'/assistant/<string:assistant_type>/refine/<int:card_id>', methods=['POST'])
    @users.require_auth(token2expiration)
    def autorefine_card(card_id: int, assistant_type: str, token: str):
        assistant = exists(assistants.get(assistant_type, None), "Assistant not available")
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        with auth_lock:
            creator = token2user.get(token, None)
            if creator != card.creator: abort(403, "Only the card's creator can refine it in-place.")
            runs = user2agent_use.get(creator, 0)
            if runs>=max_agents_per_user: abort(403, f"You are running too many agents aleady ({max_agents_per_user}). Please wait for one to finish first.")
            user2agent_use[creator] = runs+1
        status = card.autorefine(assistant, logger, jobs_tracker, trigger_on_agent_end(creator))
        logger.info(f"requested card {card_id} refinement from {assistant_type}", user=creator)
        return jsonify(status)

    # TODO:
    # It is unclear how to trigger an trigger_on_agent_end(creator) once the field is refined and thus this is
    # disabled until needed or until such a callback is added. The UI does not seem to use this function right
    # now, so the change is not breaking.
    # @app.route(domain_prefix+'/assistant/<string:assistant_type>/refinefield/<int:card_id>', methods=['POST'])
    # @users.require_auth(token2expiration)
    # def autorefine_field(card_id: int, assistant_type: str, token: str):
    #     assistant = exists(assistants.get(assistant_type, None), "Assistant not available")
    #     card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
    #     with auth_lock:
    #         creator = token2user.get(token, None)
    #         if creator != card.creator: abort(403, "Only the card's creator can refine it in-place.")
    #         runs = user2agent_use.get(creator, 0)
    #         if runs >= max_agents_per_user: abort(403, f"You are running too many agents aleady ({max_agents_per_user}). Please wait for one to finish first.")
    #         user2agent_use[creator] = runs + 1
    #     data = request.get_json()
    #     text = data.get('value', '')
    #     refined_stream = assistant.refine_field(text, logger, trigger_on_agent_end(creator))
    #     logger.info(f"requested field card {card_id} refinement from {assistant_type}", user=creator)
    #     return Response(refined_stream, content_type="application/x-ndjson")
    
    @app.route(domain_prefix+'/job/<int:card_id>', methods=['GET'])
    @users.require_auth(token2expiration)
    def card_job(card_id: int, token: str):
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        with auth_lock: creator = token2user.get(token, None)
        # if creator!=card.creator: abort(403, "Only the card's creator can see its status.")
        status = jobs_tracker.get(card_id)
        if status:
            return jsonify(status.to_dict())
        return jsonify({})
    
    @app.route(domain_prefix+'/emissions/<int:card_id>/last', methods=['GET'])
    @users.require_auth(token2expiration)
    def get_emissions_last(card_id: int, token: str):
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        with auth_lock: creator = token2user.get(token, None)
        if creator!=card.creator: abort(403, "Only the card's creator can see the emissions.")
        emissions_out = jobs_tracker.flash_codecarbon(card_id)
        return jsonify(emissions_out)
    
    @app.route(domain_prefix+'/emissions/<int:card_id>/flash', methods=['GET'])
    @users.require_auth(token2expiration)
    def flash_emissions_last(card_id: int, token: str):
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        with auth_lock: creator = token2user.get(token, None)
        if creator!=card.creator: abort(403, "Only the card's creator can pop the emissions.")
        emissions_out = jobs_tracker.flash_codecarbon(card_id)
        return jsonify(emissions_out)
    
    @app.route(domain_prefix+'/emissions/<int:card_id>/chat/flash', methods=['GET'])
    def flash_emissions_last_chat(card_id: int):
        card = exists(find_card(card_id), "Model card does not exist or has been deleted.")
        emissions_out = jobs_tracker.flash_codecarbon(str(card_id)+'_chat')
        return jsonify(emissions_out)

    @app.route(domain_prefix+"/card/<int:card_id>/download/<string:fformat>", methods=["GET"])
    def download_card(card_id, fformat):
        with exists(find_card(card_id), "Model card does not exist or has been deleted.") as card:
            content, mimetype, filename = card2format(card, fformat)
        return Response(content, mimetype=mimetype, headers={"Content-Disposition": f"attachment; filename={filename}"})

    @app.route(domain_prefix+'/eval_adapter/<int:card_id>', methods=['POST'])
    @users.require_auth(token2expiration)
    def eval_adapter_endpoint(card_id, token: str):
        card_entry = find_card(card_id)
        with auth_lock: creator = token2user.get(token, None)
        if creator != card_entry.creator: abort(403, "Only the card's creator can edit it.")
        
        data = request.get_json()
        if not data:
            return abort(400, "Empty JSON")
        with exists(find_card(card_id), "Model card does not exist or has been deleted.") as card:
            try:
                html_formated_data = eval_adapter(data)
                card.data.performance.metrics += html_formated_data
                card.data.validate_integrity()
                card_entry.commit_card()
            except AssertionError as e: abort(404, "AssertionError: "+str(e))
            except Exception as e: abort(404, "Exception: "+str(e))
            logger.info("updated a card with eval data", user=creator)
            return jsonify(converters.dict2dynamic(card.data, {"title"})
                |{"description": card.summary(), "quality": card.quality(), "energy": card.energy(), "creator": card_entry.creator})

    @app.route(domain_prefix+"/options/<string:section>/<string:field>", methods=["GET"])
    def get_options(section, field):
        try:
            result = ModelCard().data[section][field].options()[:-3]
            return jsonify(result)
        except Exception as e:
            logger.error("No options for " + section + " " + field)
            abort(400, "No options for " + section + " " + field)

    def gc():
        while True:
            now = time.monotonic()
            one_hour = 3600
            to_delete = []
            with card_cache_lock:
                for card_id, entry in list(card_cache.items()):
                    if entry is None:
                        to_delete.append(card_id)
                        continue
                    with entry.lock:
                        if not entry._is_completing and now-entry.last_accessed>one_hour:
                            to_delete.append(card_id)
                for card_id in to_delete: card_cache.pop(card_id, None)
            time.sleep(600)  # run every 10 minutes

    logger.ok("Server is ready: http://127.0.0.1:5000"+domain_prefix)
    return app, gc, monitor
