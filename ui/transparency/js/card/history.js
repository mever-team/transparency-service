/* Transparent AI — version history and comparison graph.
 * Drop-in script; styles are scoped to this component. */
function compressHistory(historyEdges, hidden, nodeIds) {
    const visible = new Set([...nodeIds].filter(id => !hidden.has(id)));
    const children = new Map();
    const compactHistory = [];
    for (const [u, v, msg] of historyEdges) {
        if (u === v) {
            if (visible.has(u)) compactHistory.push([u, v, msg]);
            continue;
        }
        if (!children.has(u)) children.set(u, []);
        children.get(u).push([v, msg]);
    }
    // Connect visible descendants through hidden drafts without exposing
    // their identity, version or edit messages. Keep separate visible roots.
    for (const start of visible) {
        const seen = new Set([start]);
        const pending = [...(children.get(start) || [])];
        while (pending.length) {
            const [next, msg] = pending.pop();
            if (seen.has(next)) continue;
            seen.add(next);
            if (visible.has(next)) compactHistory.push([start, next, msg]);
            else for (const edge of children.get(next) || []) pending.push(edge);
        }
    }
    return {compactHistory, newRootId: visible.size ? Math.min(...visible) : null};
}

function installHistoryStyles() {
    if (document.getElementById('trai-history-styles')) return;
    const style = document.createElement('style');
    style.id = 'trai-history-styles';
    style.textContent = `
.trai-history {
    --hg-surface:var(--trai-surface,var(--bg-primary,#fff));
    --hg-ink:var(--trai-ink,var(--text-primary,#20252b));
    --hg-muted:var(--trai-muted,var(--text-secondary,#626b75));
    --hg-accent:var(--trai-accent,var(--green-primary,#287c62));
    --hg-warn:var(--trai-warn,var(--yellow-primary,#a67a12));
    --hg-compare:var(--trai-danger,var(--red-primary,#c73e3e));
    --hg-line:var(--trai-line,color-mix(in srgb,var(--hg-ink) 13%,transparent));
    min-width:0; width:100%; box-sizing:border-box; color:var(--hg-ink);
    font:inherit; font-size:13px; line-height:1.45;
}
.trai-history .hg-toolbar {display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:6px 12px;margin:0 0 6px;}
.trai-history .hg-toggle {display:inline-flex;align-items:center;gap:7px;float:none;margin:0;min-height:28px;padding:4px 8px;border:1px solid var(--hg-line);border-radius:6px;background:var(--hg-surface);color:var(--hg-ink);font:inherit;font-weight:500;line-height:1.35;cursor:pointer;box-shadow:none;text-transform:none;}
.trai-history .hg-toggle:hover {border-color:var(--hg-muted);}
.trai-history .hg-toggle[aria-pressed=true] {border-color:var(--hg-accent);color:var(--hg-accent);background:color-mix(in srgb,var(--hg-accent) 7%,var(--hg-surface));}
.trai-history .hg-help {margin:0 0 7px;color:var(--hg-muted);font-size:12px;}
.trai-history .hg-viewport {max-width:100%;overflow:auto;box-sizing:border-box;border:1px solid var(--hg-line);border-radius:8px;background:color-mix(in srgb,var(--hg-ink) 2%,var(--hg-surface));scrollbar-width:thin;}
.trai-history .hg-stage {position:relative;box-sizing:border-box;min-width:100%;}
.trai-history .hg-edges {position:absolute;inset:0;display:block;max-width:none;pointer-events:none;overflow:visible;}
.trai-history .hg-edge {fill:none;stroke:var(--hg-muted);stroke-width:1.3;stroke-opacity:.72;pointer-events:stroke;}
.trai-history .hg-card {position:absolute;display:flex;flex-direction:column;justify-content:center;gap:1px;box-sizing:border-box;margin:0;padding:6px 8px;text-align:left;border:1px solid var(--hg-line);border-radius:6px;background:var(--hg-surface);color:var(--hg-ink);text-decoration:none;box-shadow:none;line-height:1.25;overflow:hidden;}
.trai-history .hg-card:hover {border-color:var(--hg-muted);background:color-mix(in srgb,var(--hg-ink) 3%,var(--hg-surface));color:var(--hg-ink);text-decoration:none;}
.trai-history .hg-card.is-current {border-color:var(--hg-accent);background:color-mix(in srgb,var(--hg-accent) 6%,var(--hg-surface));}
.trai-history .hg-card.is-compared {border-color:var(--hg-compare);background:color-mix(in srgb,var(--hg-compare) 6%,var(--hg-surface));}
.trai-history .hg-card.is-draft:not(.is-current):not(.is-compared) {border-color:var(--hg-warn);}
.trai-history .hg-card:focus-visible,.trai-history .hg-toggle:focus-visible,.trai-history .hg-viewport:focus-visible {outline:2px solid var(--hg-accent);outline-offset:-2px;}
.trai-history .hg-name {font-size:13px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.trai-history .hg-version {font-size:11px;font-weight:500;color:var(--hg-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.trai-history .hg-message {font-size:11px;color:var(--hg-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.trai-history .is-draft .hg-version {color:var(--hg-warn);}
.trai-history .hg-empty {margin:0;padding:14px 0;color:var(--hg-muted);}
@media (max-width:650px) {.trai-history .hg-toolbar{gap:8px}}
`;
    document.head.appendChild(style);
}

// Directed, layered layout. Virtual waypoints keep long edges out of cards.
function layoutHistoryGraph(visible, edges) {
    const W=164, H=68, X=210, Y=80, PAD=12;
    const nodes=new Map(visible.map(id=>[id,{id,rank:0,y:0,parents:[],children:[]}]));
    const outgoing=new Map(visible.map(id=>[id,new Set()]));
    const indegree=new Map(visible.map(id=>[id,0]));
    for (const [u,v] of edges) {
        if (outgoing.get(u).has(v)) continue;
        outgoing.get(u).add(v); indegree.set(v,indegree.get(v)+1);
    }

    // Longest directed path from a root: IDs never determine ancestry.
    const queue=visible.filter(id=>indegree.get(id)===0);
    const remaining=new Set(visible), order=[];
    for (let i=0;remaining.size;i++) {
        // Defensive fallback for malformed cyclic histories.
        if (i===queue.length) queue.push(remaining.values().next().value);
        const id=queue[i];
        if (!remaining.delete(id)) continue;
        order.push(id);
        for (const child of outgoing.get(id)) {
            if (!remaining.has(child)) continue;
            const n=nodes.get(child);
            n.rank=Math.max(n.rank,nodes.get(id).rank+1);
            indegree.set(child,indegree.get(child)-1);
            if (indegree.get(child)===0) queue.push(child);
        }
    }

    const layers=[];
    const addToLayer=n=>(layers[n.rank]??=[]).push(n);
    for (const id of order) addToLayer(nodes.get(id));
    const routes=new Map();
    const connect=(a,b)=>{a.children.push(b);b.parents.push(a);};
    for (const edge of edges) {
        const [u,v]=edge, a=nodes.get(u), b=nodes.get(v), path=[a];
        let prev=a;
        for (let rank=a.rank+1;rank<b.rank;rank++) {
            const n={rank,y:0,parents:[],children:[],virtual:true};
            addToLayer(n); connect(prev,n); path.push(n); prev=n;
        }
        if (a.rank<b.rank) connect(prev,b);
        path.push(b); routes.set(edge,path);
    }

    // A few barycentric sweeps group siblings and reduce crossings.
    const indexLayer=layer=>layer.forEach((n,i)=>n.slot=i);
    layers.forEach(indexLayer);
    const sortLayer=(layer,key)=>{
        const score=n=>n[key].length
            ? n[key].reduce((sum,p)=>sum+p.slot,0)/n[key].length : n.slot;
        layer.sort((a,b)=>score(a)-score(b)||a.slot-b.slot);
        indexLayer(layer);
    };
    for (let pass=0;pass<4;pass++) {
        for (let i=1;i<layers.length;i++) sortLayer(layers[i],'parents');
        for (let i=layers.length-2;i>0;i--) sortLayer(layers[i],'children');
    }

    // Pack each column independently; a long link needs only a narrow lane.
    const half=n=>n.virtual?4:H/2;
    const gap=Y-H;
    const span=layer=>layer.reduce((sum,n)=>sum+2*half(n),0)+gap*(layer.length-1);
    const bodyHeight=Math.max(...layers.map(span));
    for (const layer of layers) {
        let cursor=PAD+(bodyHeight-span(layer))/2;
        for (const n of layer) {n.y=cursor+half(n);cursor+=2*half(n)+gap;}
    }
    const pack=(layer,key)=>{
        const bottom=PAD+bodyHeight;
        let cursor=PAD;
        for (const n of layer) {
            const peers=n[key];
            const target=peers.length?peers.reduce((sum,p)=>sum+p.y,0)/peers.length:n.y;
            n.y=Math.max(cursor+half(n),target);cursor=n.y+half(n)+gap;
        }
        cursor=bottom;
        for (let i=layer.length-1;i>=0;i--) {
            const n=layer[i];n.y=Math.min(n.y,cursor-half(n));cursor=n.y-half(n)-gap;
        }
    };
    for (let pass=0;pass<3;pass++) {
        for (let i=1;i<layers.length;i++) pack(layers[i],'parents');
        for (let i=layers.length-2;i>=0;i--) pack(layers[i],'children');
    }
    const x=id=>PAD+nodes.get(id).rank*X;
    const y=new Map([...nodes].map(([id,n])=>[id,n.y]));
    const depth=new Map([...nodes].map(([id,n])=>[id,n.rank]));
    const width=2*PAD+(layers.length-1)*X+W;
    const height=2*PAD+bodyHeight;
    return {W,H,X,PAD,x,y,depth,width,height,order,routes};
}

function renderHistoryGraph(history, currentId, container) {
    installHistoryStyles();
    container.replaceChildren();
    const el = (tag, cls, text) => {
        const item = document.createElement(tag);
        if (cls) item.className = cls;
        if (text !== undefined) item.textContent = text;
        return item;
    };
    const panel = el('div', 'trai-history');
    container.appendChild(panel);
    const empty = () => panel.appendChild(el('p', 'hg-empty', 'No related model card versions or publicly available derivatives by other users.'));
    if (!Array.isArray(history?.edges) || !history.info) { empty(); return; }
    currentId = Number(currentId);
    const compareToId = Number(new URLSearchParams(window.location.search).get('compareto')) || null;
    const user = typeof loggedUser === 'undefined' ? null : loggedUser;
    const nodeInfo = history.info;
    const validId = id => Number.isSafeInteger(id) && id > 0;
    const sourceEdges = history.edges.filter(edge => Array.isArray(edge) && edge.length >= 2)
        .map(([u, v, msg]) => [Number(u), Number(v), String(msg ?? '')])
        .filter(([u, v]) => validId(u) && validId(v));
    const nodeIds = new Set();
    for (const [u, v] of sourceEdges) { nodeIds.add(u); nodeIds.add(v); }
    const hidden = new Set([...nodeIds].filter(id => {
        const info = nodeInfo[id];
        return !Array.isArray(info) || (!info[1] && (!user || info[0] !== user));
    }));
    const visible = [...nodeIds].filter(id => !hidden.has(id)).sort((a,b) => a-b);
    if (visible.length < 2) { empty(); return; }
    const {compactHistory} = compressHistory(sourceEdges, hidden, nodeIds);
    const selfLabels = new Map(), incomingMessages = new Map(), edges = [];
    for (const [u,v,msg] of compactHistory) {
        if (u === v) { if (msg) selfLabels.set(u,msg); continue; }
        edges.push([u,v,msg]);
        if (msg) { if (!incomingMessages.has(v)) incomingMessages.set(v,[]); incomingMessages.get(v).push(msg); }
    }

    const {W,H,X,PAD,x,y,depth,width,height,order,routes} = layoutHistoryGraph(visible,edges);

    const toolbar=el('div','hg-toolbar');
    const toggle=el('button','hg-toggle','Compare versions');
    toggle.type='button'; toggle.setAttribute('aria-pressed','false');
    toolbar.appendChild(toggle); panel.appendChild(toolbar);
    const help=el('p','hg-help','Select a version to open its model card.');
    help.setAttribute('aria-live','polite'); panel.appendChild(help);
    const viewport=el('div','hg-viewport'); viewport.tabIndex=0;
    viewport.setAttribute('role','region'); viewport.setAttribute('aria-label','Scrollable version history graph');
    const stage=el('div','hg-stage'); stage.style.width=width+'px';stage.style.height=height+'px';
    viewport.appendChild(stage);panel.appendChild(viewport);
    const NS='http://www.w3.org/2000/svg';
    const svgEl=(tag,attrs,text)=>{const item=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs||{}))item.setAttribute(k,String(v));if(text!==undefined)item.textContent=text;return item;};
    const svg=svgEl('svg',{class:'hg-edges',width,height,viewBox:`0 0 ${width} ${height}`,'aria-hidden':'true'});
    const markerId='trai-history-arrow-'+(++renderHistoryGraph.markerCount);
    const defs=svgEl('defs'), marker=svgEl('marker',{id:markerId,markerWidth:7,markerHeight:7,refX:6,refY:3.5,orient:'auto',markerUnits:'userSpaceOnUse'});
    marker.appendChild(svgEl('path',{d:'M0 0 L6 3.5 L0 7 Z',fill:'var(--hg-muted)'}));defs.appendChild(marker);svg.appendChild(defs);
    // Draw only the arrows; messages remain on cards and edge tooltips.
    for (const edge of edges) {
        const [u,v,msg]=edge, route=routes.get(edge);
        let d;
        if (depth.get(u)<depth.get(v)) {
            d=`M${x(u)+W},${y.get(u)}`;
            let px=x(u)+W, py=y.get(u);
            for (const n of route.slice(1)) {
                const nx=PAD+n.rank*X, ny=n.y, mid=(px+nx)/2;
                d+=` C${mid},${py} ${mid},${ny} ${nx},${ny}`;
                if (n.virtual) d+=` H${nx+W}`;
                px=nx+(n.virtual?W:0);py=ny;
            }
        } else {
            // Cyclic input cannot have every edge point right.
            const start=x(u)+W,end=x(v)+W,bend=Math.max(start,end)+PAD;
            d=`M${start},${y.get(u)} C${bend},${y.get(u)} ${bend},${y.get(v)} ${end},${y.get(v)}`;
        }
        const path=svgEl('path',{class:'hg-edge',d,'marker-end':`url(#${markerId})`});
        if (msg) path.appendChild(svgEl('title',{},msg));
        svg.appendChild(path);
    }
    stage.appendChild(svg);
    let compareMode=false;
    const cards=new Map();
    const href=id=>compareMode?`model_card.html?id=${currentId}&compareto=${id}`:`model_card.html?id=${id}`;
    for(const id of order){
        const [owner,version]=nodeInfo[id], draft=!version;
        const incoming=incomingMessages.get(id)||[];
        const selfMessage=selfLabels.get(id)||'';
        const message=(selfMessage !== String(version) ? selfMessage : '') || incoming[0] || '';
        const author=String(owner??'');
        const versionText=draft?'Draft':(/^version\s/i.test(String(version)) ? String(version) : 'version '+String(version));
        const messageText=[message,author?'by '+author:''].filter(Boolean).join(' ');
        const status=id===currentId?'Current card':id===compareToId?'Compared card':'';
        const link=el('a','hg-card'+(id===currentId?' is-current':id===compareToId?' is-compared':'')+(draft?' is-draft':''));
        Object.assign(link.style,{left:x(id)+'px',top:(y.get(id)-H/2)+'px',width:W+'px',height:H+'px'});
        link.href=href(id);
        const name=el('span','hg-name','Loading model name…');
        link.append(name,el('span','hg-version',versionText));
        if(messageText)link.appendChild(el('span','hg-message',messageText));
        const updateTitle=()=>{link.title=[name.textContent,versionText,messageText,...incoming.filter(msg=>msg!==message),status].filter(Boolean).join('\n');};
        updateTitle();
        // History metadata only contains owner and version; request titles
        // for visible cards only, using the existing read-only endpoint.
        fetch('/transparency/card/'+id+'/title',{credentials:'same-origin'})
            .then(response=>{if(!response.ok)throw new Error('Title unavailable');return response.json();})
            .then(title=>{if(link.isConnected){name.textContent=typeof title==='string' && title.trim()?title:'Untitled model';updateTitle();}})
            .catch(()=>{if(link.isConnected){name.textContent='Model name unavailable';updateTitle();}});
        if(id===currentId)link.setAttribute('aria-current','page');
        cards.set(id,link);stage.appendChild(link);
    }
    toggle.addEventListener('click',()=>{
        compareMode=!compareMode;toggle.setAttribute('aria-pressed',String(compareMode));
        toggle.textContent=compareMode?'Compare: on':'Compare versions';
        help.textContent=compareMode?'Select a version to compare with the current card.':'Select a version to open its model card.';
        for(const [id,link] of cards)link.href=href(id);
    });
    // Keep the current version in view when opening a wide history.
    requestAnimationFrame(()=>{
        if(!viewport.isConnected||!cards.has(currentId))return;
        const center=x(currentId)+W/2;
        viewport.scrollLeft=Math.max(0,center-viewport.clientWidth/2);
    });
}

renderHistoryGraph.markerCount=0;
