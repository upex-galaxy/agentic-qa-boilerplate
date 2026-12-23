export const CSS = String.raw`
:root{color-scheme:light dark;--bg:#f4f1ea;--panel:#fffdf8;--card:#ffffff;--ink:#1b2430;--mut:#5d6877;--line:#c9c2b4;--soft:#ebe6da;--acc:#0a5ec2;--acc-ink:#ffffff;--warn:#8a5a00;--shadow:0 1px 2px rgba(20,24,30,.08),0 4px 14px rgba(20,24,30,.06);--c-skill:#7a3fd1;--c-hook:#b25400;--c-agent:#0b7a8a;--c-ci-job:#1f6fd0;--c-mcp-server:#9a2c6f;--c-instruction:#2c6e3f;--c-artifact:#7a6200;--c-event:#a02a2a;--c-check:#177a52;--c-policy:#4b5a8a;--c-script:#44505f;--c-config:#6b4f2a;--c-decision:#a02a2a;--c-extension:#8a3c9c;--c-worker:#3d6f8f}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0f141b;--panel:#161d27;--card:#1b2431;--ink:#e7edf5;--mut:#9aa8b8;--line:#334255;--soft:#1d2733;--acc:#6db1ff;--acc-ink:#07111f;--warn:#e0b050;--shadow:0 1px 2px rgba(0,0,0,.5),0 6px 18px rgba(0,0,0,.35);--c-skill:#b996ff;--c-hook:#ffb060;--c-agent:#5fd4e4;--c-ci-job:#7db5ff;--c-mcp-server:#ff8fcf;--c-instruction:#7fdc98;--c-artifact:#ecd067;--c-event:#ff9a9a;--c-check:#6fe0b0;--c-policy:#a4b4ee;--c-script:#b3bfcd;--c-config:#d9b98a;--c-decision:#ff9a9a;--c-extension:#d79bea;--c-worker:#8cc4e6}}
:root[data-theme=dark]{--bg:#0f141b;--panel:#161d27;--card:#1b2431;--ink:#e7edf5;--mut:#9aa8b8;--line:#334255;--soft:#1d2733;--acc:#6db1ff;--acc-ink:#07111f;--warn:#e0b050;--shadow:0 1px 2px rgba(0,0,0,.5),0 6px 18px rgba(0,0,0,.35);--c-skill:#b996ff;--c-hook:#ffb060;--c-agent:#5fd4e4;--c-ci-job:#7db5ff;--c-mcp-server:#ff8fcf;--c-instruction:#7fdc98;--c-artifact:#ecd067;--c-event:#ff9a9a;--c-check:#6fe0b0;--c-policy:#a4b4ee;--c-script:#b3bfcd;--c-config:#d9b98a;--c-decision:#ff9a9a;--c-extension:#d79bea;--c-worker:#8cc4e6}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:8px;top:-48px;background:var(--acc);color:var(--acc-ink);padding:8px 12px;border-radius:6px;z-index:20}.skip:focus{top:8px}
:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
button,input{font:inherit;color:inherit}
header{padding:10px 16px 8px;border-bottom:1px solid var(--line);background:var(--panel);display:grid;gap:8px}
.top{display:flex;gap:12px 20px;flex-wrap:wrap;align-items:center;justify-content:space-between}
h1{margin:0;font-size:17px;letter-spacing:.01em}.meta{margin:0;color:var(--mut);font-size:12px}
.meta code{font-family:ui-monospace,"SF Mono",Menlo,monospace}
.ctl{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}.seg input{position:absolute;opacity:0;width:1px;height:1px}
.seg label{padding:6px 12px;cursor:pointer;min-height:32px;display:inline-flex;align-items:center}
.seg input:checked+label{background:var(--acc);color:var(--acc-ink);font-weight:600}.seg input:focus-visible+label{outline:3px solid var(--acc);outline-offset:-3px}
.btn{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:5px 11px;min-height:32px;min-width:32px;cursor:pointer}.btn:hover{border-color:var(--acc)}
.btn[aria-pressed=true]{background:var(--acc);color:var(--acc-ink);border-color:var(--acc)}
.search{position:relative}.search input{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:6px 10px;min-height:32px;width:min(260px,60vw)}
.check{display:inline-flex;gap:6px;align-items:center;cursor:pointer}
.pills{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px;scrollbar-width:thin}
.pill{flex:none;display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line);background:var(--card);border-radius:999px;padding:3px 10px;min-height:28px;cursor:pointer;font-size:12.5px}
.pill svg{width:14px;height:14px;color:var(--k,var(--mut))}.pill[aria-pressed=false]{opacity:.5;text-decoration:line-through}
.pill .n{color:var(--mut);font-variant-numeric:tabular-nums}
.plabel{flex:none;color:var(--mut);font-size:12px;align-self:center;padding-right:2px}
main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 400px}
#stage{position:relative;min-width:0;min-height:0;background:radial-gradient(circle at 1px 1px,var(--line) 1px,transparent 0) 0 0/24px 24px,var(--bg)}
#graph{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab;display:block}#graph.panning{cursor:grabbing}
.tools{position:absolute;left:12px;bottom:12px;display:flex;flex-direction:column;gap:6px;z-index:3}
.tools .btn{box-shadow:var(--shadow);font-weight:600}.zoom{position:absolute;right:12px;bottom:12px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:3px 9px;font-size:12px;color:var(--mut);z-index:3}
.hint{position:absolute;left:50%;transform:translateX(-50%);bottom:12px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:4px 10px;font-size:12px;color:var(--mut);z-index:3;max-width:min(520px,60%)}
.zone rect{fill:var(--soft);opacity:.55;stroke:var(--line);stroke-width:1}.zone text{font-size:13px;font-weight:700;fill:var(--mut);letter-spacing:.04em;text-transform:uppercase}
.node{cursor:pointer}.node .card{fill:var(--card);stroke:var(--line);stroke-width:1.4;filter:drop-shadow(0 1px 2px rgba(0,0,0,.12))}
.node .bar{fill:var(--k)}.node .ic{color:var(--k)}.node .t{font-size:14.5px;font-weight:650;fill:var(--ink)}.node .s{font-size:11px;fill:var(--mut);letter-spacing:.04em;text-transform:uppercase}
.node .badge rect{fill:none;stroke:var(--mut);stroke-width:1}.node .badge text{font-size:10.5px;fill:var(--mut)}
.node.st-configured .badge rect{fill:var(--soft);stroke:none}.node.st-documented .badge rect{stroke-dasharray:4 2}.node.st-inferred .badge rect{stroke-dasharray:1.5 2.5}
.node.disc .card{stroke-dasharray:6 4}
.node:hover .card,.node.sel .card,.node:focus-visible .card{stroke:var(--k);stroke-width:2.6}
.node.match .card{stroke:var(--acc);stroke-width:3}
.edge .ln{fill:none;stroke:var(--mut);stroke-width:1.7}.edge .hit{fill:none;stroke:transparent;stroke-width:16}
.edge.st-documented .ln{stroke-dasharray:7 4}.edge.st-inferred .ln{stroke-dasharray:2 4}
.edge .lb{font-size:11px;fill:var(--ink);paint-order:stroke;stroke:var(--bg);stroke-width:4px;text-anchor:middle}
.edge:hover .ln,.edge.sel .ln,.edge.hl .ln{stroke:var(--acc);stroke-width:2.8}.edge.hl .lb{fill:var(--acc)}
.edge{cursor:pointer}.edge:focus-visible .ln{stroke:var(--acc);stroke-width:3}
#arrow path{fill:var(--mut)}#arrow-hl path{fill:var(--acc)}
.dim{opacity:.3}.off{visibility:hidden}.hid{display:none}
.nolabel .edge .lb,.nolabel .node .s{display:none}
.node,.edge,.zone{transition:opacity .15s}
aside{background:var(--panel);border-left:1px solid var(--line);overflow:auto;padding:14px 16px 24px;min-height:0}
aside h2{margin:0 0 2px;font-size:16px;display:flex;gap:8px;align-items:center}aside h2 svg{width:20px;height:20px;flex:none;color:var(--k,var(--mut))}
aside h3{margin:16px 0 6px;font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--mut)}
aside p{margin:6px 0}.chips{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0}
.chip{border:1px solid var(--line);border-radius:999px;padding:1px 9px;font-size:12px;background:var(--card)}.chip.st-documented{border-style:dashed}.chip.st-inferred{border-style:dotted}
.links{list-style:none;margin:0;padding:0;display:grid;gap:4px}.links button{width:100%;text-align:left;border:1px solid var(--line);background:var(--card);border-radius:8px;padding:5px 9px;cursor:pointer;min-height:30px}.links button:hover{border-color:var(--acc)}
.links .v{color:var(--mut);font-size:12px}
.src{margin:8px 0 14px;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--card)}
.src header{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:6px 8px;border:0;border-bottom:1px solid var(--line);background:var(--soft)}
.src code.ref{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12px;word-break:break-all}
.src pre{margin:0;overflow:auto;font:12px/1.5 ui-monospace,"SF Mono",Menlo,monospace;max-height:300px;padding:6px 0}
.src .ln{display:grid;grid-template-columns:44px 1fr;white-space:pre}.src .ln i{font-style:normal;color:var(--mut);text-align:right;padding-right:10px;user-select:none}.src .ln.hl{background:color-mix(in srgb,var(--acc) 22%,transparent);box-shadow:inset 3px 0 var(--acc)}
.rule{font-size:11.5px;color:var(--mut);padding:4px 8px 6px;border-top:1px solid var(--line)}
.empty p{color:var(--mut)}.legend{display:grid;gap:4px;font-size:12.5px;color:var(--mut)}
.close{display:none}
details.eq{padding:8px 16px;background:var(--panel);border-top:1px solid var(--line);font-size:13px;max-height:30vh;overflow:auto}details.eq ol{padding-left:20px}
@media (max-width:860px){main{grid-template-columns:minmax(0,1fr)}aside{position:fixed;left:0;right:0;bottom:0;max-height:58dvh;border-left:0;border-top:1px solid var(--line);border-radius:14px 14px 0 0;box-shadow:var(--shadow);transform:translateY(105%);z-index:10}aside.open{transform:none}.close{display:inline-flex;margin-left:auto}.hint{display:none}.tools{bottom:12px}}
@media (max-width:860px){h1{font-size:15px}.ctl{gap:6px}.search input{width:46vw}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}}
`;
