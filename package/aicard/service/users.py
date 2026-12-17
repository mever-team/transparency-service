from functools import wraps

import requests
import base64
import sqlite3
import bcrypt
import time
import os
import atexit
import sys
import jwt
from jwt import PyJWKClient, PyJWKSet
from flask import request, abort, Response
from aicard.card import ModelCard



def hash_password(password: str) -> str:
    if not password: return password
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()

def verify_password(password: str, hashed: str) -> bool:
    if not password or not hashed: return False
    return bcrypt.checkpw(password.encode(), hashed.encode())

import sqlite3
import shutil
import subprocess
import os
import atexit
import sys
import time
import re
import base64

import requests
import bcrypt
import jwt
from jwt import PyJWKClient, PyJWKSet
from flask import request, abort, Response
from functools import wraps
from aicard.card import ModelCard


def hash_password(password: str) -> str:
    if not password: return password
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()

def verify_password(password: str, hashed: str) -> bool:
    if not password or not hashed: return False
    return bcrypt.checkpw(password.encode(), hashed.encode())

def _ensure_db_integrity(db_path: str, logger):
    from pathlib import Path
    p = Path(db_path)
    if not p.exists(): return
    healthy = False
    try:
        with sqlite3.connect(str(p), timeout=5) as probe:
            probe.execute("PRAGMA journal_mode=WAL")
            result = probe.execute("PRAGMA integrity_check").fetchone()
            healthy = result and result[0] == "ok"
            if not healthy: logger.warn(f"Integrity check returned: {result[0] if result else 'no result'}")
    except sqlite3.DatabaseError as e:
        logger.warn(f"Could not open database for integrity check: {e}")
    if healthy:
        logger.ok(f"Database found and healthy: {db_path}")
        return
    backup = p.with_suffix(".corrupted.bak")
    shutil.copy2(str(p), str(backup))
    logger.warn(f"Corrupted database backed up to: {backup}")
    if not shutil.which("sqlite3"):
        raise RuntimeError(f"sqlite3 CLI not found — cannot attempt recovery. Corrupted database backed up at {backup}.")
    recovered = p.with_suffix(".recovered.db")
    try:
        recover_sql = subprocess.run(
            ["sqlite3", str(p), ".recover"],
            capture_output=True, text=True
        )
        if not recover_sql.stdout.strip():
            raise RuntimeError( f"sqlite3 .recover produced no output. stderr: {recover_sql.stderr}")
        result = subprocess.run(["sqlite3", str(recovered)], input=recover_sql.stdout, capture_output=True, text=True)
        if result.returncode != 0:
            raise RuntimeError(f"Failed to import recovered SQL: {result.stderr}")
    except Exception as e: raise RuntimeError(f"[DB] Recovery failed. Corrupted database saved at {backup}. Error: {e}")
    try:
        with sqlite3.connect(str(recovered), timeout=5) as probe:
            result = probe.execute("PRAGMA integrity_check").fetchone()
            if not result or result[0] != "ok": raise RuntimeError(f"Recovered database failed integrity check: {result}")
    except sqlite3.DatabaseError as e: raise RuntimeError(f"[DB] Recovered database is unreadable: {e}")

    with sqlite3.connect(str(p), timeout=10) as conn:
        result = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        if result[0] != 0: logger.warn("WAL checkpoint could not complete")
    os.replace(str(recovered), str(p))
    logger.info(f"Recovery successful. Original backed up at {backup}.")


class UserDB:
    def __init__(self, logger, root:str="db", admin_name:str="admin", admin_password:str="admin", admin_email:str=""): # pragma: no cover
        if not root:
            logger.info("Initializing non-persistent testing database")
            conn = sqlite3.connect(":memory:", check_same_thread=True)
            self.db_path = None
        else:
            os.makedirs(root, exist_ok=True)
            self.db_path = os.path.join(root, "auth.db")
            _ensure_db_integrity(self.db_path, logger)
            conn = sqlite3.connect(self.db_path, check_same_thread=True)
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode=WAL;")

        # create user tables
        conn.execute('''CREATE TABLE IF NOT EXISTS users (
            username TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            password TEXT NOT NULL
        )''')
        conn.execute('''CREATE TABLE IF NOT EXISTS pending_users (
            username TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            password TEXT NOT NULL
        )''')

        # create report table
        conn.execute('''CREATE TABLE IF NOT EXISTS reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            card_id INTEGER NOT NULL,
            message TEXT NOT NULL,
            FOREIGN KEY(card_id) REFERENCES cards(id) ON DELETE CASCADE
        )''')

        # create model card table
        prototype = ModelCard()
        col_names = list(prototype.data.flatten().keys())
        assert "user" not in col_names and "id" not in col_names and "desc" not in col_names and "timestamp" not in col_names and "quality" not in col_names and "aiact" not in col_names and "report_count" not in col_names, \
            "The ModelCard schema cannot be defined to include id, user, desc, timestamp, quality, aiact, or report_count fields at the top level, since these are externally managed by the service database"
        col_defs = ",\n    ".join([f'"{col}" TEXT' for col in col_names])
        create_cards_table = f'''CREATE TABLE IF NOT EXISTS cards (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user TEXT NOT NULL,
            desc TEXT NOT NULL,
            quality DOUBLE,
            aiact DOUBLE,
            timestamp INT,
            report_count INTEGER NOT NULL DEFAULT 0,
            {col_defs},
            FOREIGN KEY(user) REFERENCES users(username) ON DELETE CASCADE
        )'''
        conn.execute(create_cards_table)

        # maintenance - TODO: REMOVE THIS SNIPPET IN FUTURE SERVER VERSIONS
        existing_cols = {row[1] for row in conn.execute("PRAGMA table_info(cards)").fetchall()}
        if "quality" not in existing_cols:
            conn.execute("ALTER TABLE cards ADD COLUMN quality DOUBLE")
        if "aiact" not in existing_cols:
            conn.execute("ALTER TABLE cards ADD COLUMN aiact DOUBLE")
        if "timestamp" not in existing_cols:
            conn.execute("ALTER TABLE cards ADD COLUMN timestamp INTEGER")

        # maintenance - TODO: REMOVE THIS SNIPPET IN FUTURE SERVER VERSIONS
        cursor = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='card_children'")
        exists = cursor.fetchone() is not None
        if exists and not conn.execute("SELECT COUNT(*) FROM card_children").fetchone()[0]:
            conn.execute("DROP TABLE card_children")

        # maintenance - TODO: REMOVE THIS SNIPPET IN FUTURE SERVER VERSIONS
        if "report_count" not in existing_cols:
            conn.execute('ALTER TABLE cards ADD COLUMN report_count INTEGER NOT NULL DEFAULT 0')

        # create card children table
        conn.execute('''CREATE TABLE IF NOT EXISTS card_children (
            parent_id INTEGER NOT NULL,
            child_id INTEGER NOT NULL,
            message TEXT DEFAULT '',
            FOREIGN KEY(parent_id) REFERENCES cards(id) ON DELETE CASCADE,
            FOREIGN KEY(child_id) REFERENCES cards(id) ON DELETE CASCADE,
            PRIMARY KEY(parent_id, child_id)
        )''')

        conn.execute('''
        CREATE INDEX IF NOT EXISTS idx_card_children_child
        ON card_children(child_id)
        ''')

        conn.execute('''
        CREATE TRIGGER IF NOT EXISTS card_children_rewire_parent_deleted
        BEFORE DELETE ON card_children
        WHEN OLD.parent_id != OLD.child_id
          AND NOT EXISTS (SELECT 1 FROM cards WHERE id = OLD.parent_id)
        BEGIN
            INSERT OR IGNORE INTO card_children (parent_id, child_id, message)
            SELECT
                cc.parent_id,
                OLD.child_id,
                cc.message
            FROM card_children AS cc
            WHERE cc.child_id = OLD.parent_id
              AND cc.parent_id != OLD.child_id;
        END;
        ''')

        conn.execute('''
        CREATE TRIGGER IF NOT EXISTS card_children_rewire_child_deleted
        BEFORE DELETE ON card_children
        WHEN OLD.parent_id != OLD.child_id
          AND NOT EXISTS (SELECT 1 FROM cards WHERE id = OLD.child_id)
        BEGIN
            INSERT OR IGNORE INTO card_children (parent_id, child_id, message)
            SELECT
                OLD.parent_id,
                cc.child_id,
                cc.message
            FROM card_children AS cc
            WHERE cc.parent_id = OLD.child_id
              AND cc.child_id != OLD.parent_id;
        END;
        ''')

        # report counting (INVARIANCE: CAN ONLY INSERT OR DELETE REPORTS)
        conn.executescript("""
        CREATE TRIGGER IF NOT EXISTS reports_ai AFTER INSERT ON reports
        BEGIN
            UPDATE cards SET report_count = report_count + 1
            WHERE id = NEW.card_id;
        END;
        """)
        conn.executescript("""
        CREATE TRIGGER IF NOT EXISTS reports_ad AFTER DELETE ON reports
        BEGIN
            UPDATE cards SET report_count = report_count - 1
            WHERE id = OLD.card_id;
        END;
        """)

        # automatic migration if needed
        expected_columns = ['id', 'user', 'desc', 'quality', 'aiact', 'timestamp', 'report_count'] + col_names
        cursor = conn.execute("PRAGMA table_info(cards)")
        existing_columns = [row[1] for row in cursor.fetchall()]

        missing = [col for col in expected_columns if col not in existing_columns]
        redundant = [col for col in existing_columns if col not in expected_columns]

        if missing or redundant:
            logger.warn("The prototype for ModelCard does not match the database schema of cards. Migrating...")
            if missing:
                logger.warn(f"Adding missing columns: {', '.join(missing)}")
                for col in missing:
                    conn.execute(f'ALTER TABLE cards ADD COLUMN "{col}" TEXT')
            if redundant:
                logger.warn(f"The following columns are leftover and will be removed: {', '.join(redundant)}")
                print("To proceed with removing leftover columns, type 'migrate' and press Enter. Otherwise delete the database file")
                user_input = input(">> ").strip().lower()
                if user_input != "migrate":
                    logger.error("Migration cancelled. Please review the ModelCard schema.")
                    sys.exit(1)
                # SQLite doesn't support DROP COLUMN directly. So we recreate the table:
                temp_cols = [col for col in existing_columns if col not in redundant]
                temp_col_str = ', '.join([f'"{col}"' for col in temp_cols])
                conn.execute("BEGIN")
                conn.execute(f'CREATE TABLE cards_new AS SELECT {temp_col_str} FROM cards')
                conn.execute('DROP TABLE cards')
                conn.execute(create_cards_table)
                insert_cols = ', '.join(temp_cols)
                select_cols = ', '.join(temp_cols)
                conn.execute(f'INSERT INTO cards ({insert_cols}) SELECT {select_cols} FROM cards_new')
                conn.execute('DROP TABLE cards_new')
                conn.commit()
            else: logger.info("There are no leftover columns to be removed")
            conn.execute("DROP TABLE IF EXISTS cards_fts")
            logger.info("Rebuilding inverse search index")

        # create inverse index table
        fts_cols = ['desc'] + col_names  # desc + all dynamic ModelCard fields
        fts_col_defs = ",\n    ".join([f'"{col}"' for col in fts_cols])
        create_fts = f"""
        CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(
            {fts_col_defs},
            content='cards',
            content_rowid='id',
            tokenize='trigram'
        );
        """
        conn.execute(create_fts)

        # automatic synchronization triggers (avoids book-keeping from our end)
        conn.executescript(f"""
        CREATE TRIGGER IF NOT EXISTS cards_ai AFTER INSERT ON cards BEGIN
          INSERT INTO cards_fts(rowid, {', '.join(fts_cols)})
          VALUES (new.id, {', '.join(['new.' + c for c in fts_cols])});
        END;

        CREATE TRIGGER IF NOT EXISTS cards_ad AFTER DELETE ON cards BEGIN
          INSERT INTO cards_fts(cards_fts, rowid, {', '.join(fts_cols)})
          VALUES('delete', old.id, {', '.join(['old.' + c for c in fts_cols])});
        END;

        CREATE TRIGGER IF NOT EXISTS cards_au AFTER UPDATE ON cards BEGIN
          INSERT INTO cards_fts(cards_fts, rowid, {', '.join(fts_cols)})
          VALUES('delete', old.id, {', '.join(['old.' + c for c in fts_cols])});
          INSERT INTO cards_fts(rowid, {', '.join(fts_cols)})
          VALUES (new.id, {', '.join(['new.' + c for c in fts_cols])});
        END;
        """)

        fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:logger.warn(f"Database contains {len(fk_errors)} foreign-key violations: {fk_errors[:10]}")
        self._ensure_fts_integrity(conn, logger)

        conn.commit()
        atexit.register(conn.close)
        self.conn = conn

        # recalculate stuff after important migrations
        if "quality" not in existing_cols or "aiact" not in existing_cols:
            logger.info("Recalculating model card scores after migration...")
            cursor = conn.execute("SELECT * FROM cards")
            columns = [col[0] for col in cursor.description]
            rows = cursor.fetchall()
            cursor.close()
            for row in rows:
                flattened = dict(zip(columns, row))
                card_id = flattened.pop("id")
                flattened.pop("user", None)
                card = ModelCard()
                card.data.assign_flattened(flattened)
                conn.execute(
                    "UPDATE cards SET quality = ?, aiact = ? WHERE id = ?",
                    (card.quality(), card.aiact(), card_id)
                )
            conn.commit()
            logger.ok(f"Recalculated scores for {len(rows)} model cards.")


        if root == 'db_pytest':
            self.insert_user("users", "pytest", "", "pytest")
            logger.info("Test run detected. Initializing pytest user.\n * name: pytest\n * password: pytest")
        if not self.find_user("users", admin_name):
            self.insert_user("users", admin_name, admin_email, admin_password)
            logger.info("First time run detected.")
            logger.ok(f"Created database and administrator user with default credentials.\n * name: {admin_name}\n * password: {admin_password}")
            if admin_password=="admin": logger.warn("REMEMBER TO CHANGE THE DEFAULT ADMINISTRATOR PASSWORD")
        else:
            new_hash = hash_password(admin_password)
            self.conn.execute("UPDATE users SET password=? WHERE username=?", (new_hash, admin_name))
            logger.ok("Database loaded.")
            if admin_password=="admin": logger.warn("REMEMBER TO CHANGE THE DEFAULT ADMINISTRATOR PASSWORD")

    def _ensure_fts_integrity(self, conn, logger):
        try:
            conn.execute("INSERT INTO cards_fts(cards_fts, rank) VALUES('integrity-check', 1)")
            logger.ok("FTS5 index integrity verified.")
        except sqlite3.DatabaseError as e:
            logger.warn(f"FTS5 index integrity check failed: {e}")
            logger.warn("Attempting to rebuild FTS5 index...")
            try:
                conn.rollback()
                conn.execute("INSERT INTO cards_fts(cards_fts) VALUES('rebuild')")
                conn.commit()
                conn.execute("INSERT INTO cards_fts(cards_fts, rank) VALUES('integrity-check', 1)")
                logger.ok("FTS5 index successfully rebuilt.")
            except sqlite3.DatabaseError as recovery_error:
                conn.rollback()
                raise RuntimeError(f"FTS5 index recovery failed: {recovery_error}") from recovery_error


    def find_user(self, table: str, username: str):
        cursor = self.conn.execute(
            f"SELECT username, email, password FROM {table} WHERE username = ?",
            (username,)
        )
        return cursor.fetchone()

    def insert_user(self, table_name: str, username: str, email: str, password: str, commit: bool=True):
        self.conn.execute(
            f"INSERT INTO {table_name} (username, email, password) VALUES (?, ?, ?)",
            (username, email, hash_password(password))
        )
        if commit: self.conn.commit()

    def create_card_relation(self, parent_id: int, child_id: int, message: str):
        cursor = self.conn.execute(
            "SELECT 1 FROM card_children WHERE parent_id = ? AND child_id = ?",
            (parent_id, child_id)
        )
        exists = cursor.fetchone() is not None
        if exists:
            self.conn.execute(
                "UPDATE card_children SET message = ? WHERE parent_id = ? AND child_id = ?",
                (message, parent_id, child_id)
            )
        else:
            self.conn.execute(
                "INSERT INTO card_children (parent_id, child_id, message) VALUES (?, ?, ?)",
                (parent_id, child_id, message)
            )
        self.conn.commit()


class CookieAuthenticator:
    def __init__(self, third_party_url, third_party_audience, register_token, logger=None):
        #self.introspect_url = third_party_url.replace("/certs", "token/introspect")
        self.jwks_client = PyJWKClient(third_party_url, cache_keys=True)
        self.audience = third_party_audience
        self.register_token = register_token
        self.logger = logger

    def validate_token(self, token: str) -> dict:
        try: signing_key = self.jwks_client.get_signing_key_from_jwt(token)
        except:
            jwks = self.jwks_client.fetch_data()
            signing_key = next(k for k in PyJWKSet.from_dict(jwks).keys if k.public_key_use == "sig")
        try:
            header = jwt.get_unverified_header(token)
            return jwt.decode(token, signing_key, algorithms=["RS256"], audience="account")
        except Exception as e:
            if self.logger: self.logger.warn(f"Token validation failed: {e}")
        return {}

def require_auth(token2expiration: dict, third_party_authenticator: CookieAuthenticator|None=None):
    def decorator(f):
        @wraps(f)
        def wrapper(*args, **kwargs):
            auth = request.headers.get("Authorization", "")
            if not auth.startswith("Bearer ") and third_party_authenticator:
                token = request.cookies.get("access_token")
                payload = third_party_authenticator.validate_token(token)
                if payload:
                    username = payload.get("username")
                    email = payload.get("email")
                    if not username: abort(401, description="Invalid cookie payload")
                    third_party_authenticator.register_token(token, username, email)
                    token2expiration[token] = time.monotonic() # we allow always, so expire immediately
                    return f(*args, **kwargs, token=token)
            # continue with normal internal validation
            if not auth.startswith("Bearer "): abort(401, description="Missing token")
            parts = auth.strip().split()
            if len(parts) != 2 or parts[0] != "Bearer": abort(401, description="Invalid token format")
            token = parts[1]
            expiry = token2expiration.get(token)
            if not expiry or time.monotonic() > expiry: abort(403, description="Token expired or invalid - please log in")
            return f(*args, **kwargs, token=token)
        return wrapper
    return decorator

def require_admin(token2expiration: dict, token2user: dict, admin_username: str):
    def decorator(f):
        @wraps(f)
        def wrapper(*args, **kwargs):
            auth = request.headers.get("Authorization", "")
            if not auth or not isinstance(auth, str): abort(401, description="Invalid token format")
            parts = auth.strip().split()
            if len(parts) != 2 or parts[0] != "Bearer": abort(403, description="Token expired or invalid - please log in")
            token = parts[1]
            expiry = token2expiration.get(token)
            if not expiry or time.monotonic() > expiry: abort(403, description="Token expired or invalid - please log in")
            if token2user.get(token, "") != admin_username: abort(403,"This is an administrator-only action.")
            return f(*args, **kwargs, token=token)
        return wrapper
    return decorator
