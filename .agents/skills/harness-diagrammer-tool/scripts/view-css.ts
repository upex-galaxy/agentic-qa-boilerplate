export const CSS = String.raw`
:root{color-scheme:light dark;
--bg:light-dark(#f6f7f9,#0f1319);--card:light-dark(#fff,#181e27);--ink:light-dark(#17202b,#e8edf4);--mut:light-dark(#566270,#a0adbd);--line:light-dark(#d7dce3,#2e3846);--soft:light-dark(#eceff3,#212936);
--acc:light-dark(#0b5cc4,#7ab6ff);--acc-soft:light-dark(#e3eefc,#1a3050);
--stop:light-dark(#b3261e,#ff9d94);--stop-soft:light-dark(#fdeceb,#3d1f1f);--guide:light-dark(#4a5563,#b3c0cf);--run:light-dark(#0b5cc4,#7ab6ff);--report:light-dark(#7a5200,#e6bd67);--report-soft:light-dark(#fbf1dc,#372b14);
--r:10px;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
:root:has(>head>meta[name=color-scheme][content=dark]){color-scheme:dark}
:root:has(>head>meta[name=color-scheme][content=light]){color-scheme:light}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);font:1rem/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,h4,p,ol,ul,dl,dd,figure,fieldset{margin:0;padding:0;border:0}
ol,ul{list-style:none}
button,input{font:inherit;color:inherit}
button{cursor:pointer;text-align:start}
a{color:var(--acc);text-underline-offset:3px}
code{font-family:var(--mono);font-size:.875em}
:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
main:focus-visible{outline:0}
[hidden]{display:none!important}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;inset:8px auto auto 8px;z-index:9;padding:8px 12px;border-radius:var(--r);background:var(--card)}
.skip:not(:focus){clip-path:inset(50%)}
.i{width:18px;height:18px;flex:none}
.sub{color:var(--mut);font-size:.8125rem}
.n{color:var(--mut);font-weight:400;font-variant-numeric:tabular-nums}

.top{display:flex;align-items:center;gap:12px;padding:10px 24px;background:var(--card)}
h1{font-size:1rem;margin-inline-end:auto;min-width:0}
h1 span{color:var(--mut);font-weight:400}
.seg{display:flex;padding:3px;border-radius:var(--r);background:var(--soft)}
.seg span{display:block;padding:5px 14px;border-radius:7px;font-size:.875rem;color:var(--mut);white-space:nowrap;cursor:pointer}
.seg input,.chips input{position:absolute;opacity:0;pointer-events:none}
.seg input:checked+span{background:var(--card);color:var(--ink);font-weight:600;box-shadow:0 1px 3px rgb(0 0 0/.18)}
.seg input:focus-visible+span,.chips input:focus-visible+span{outline:3px solid var(--acc);outline-offset:2px}
.find{position:relative;display:flex;align-items:center;gap:8px;width:260px;padding:0 10px;border:1px solid var(--line);border-radius:var(--r);background:var(--bg)}
.find>.i{color:var(--mut)}
.find input{flex:1;min-width:0;height:36px;border:0;background:none;outline:0}
.find:focus-within{outline:3px solid var(--acc);outline-offset:1px}
kbd{padding:0 6px;border:1px solid var(--line);border-radius:5px;color:var(--mut);font:.75rem/1.5 var(--mono)}
#hits{position:absolute;z-index:8;inset:calc(100% + 8px) 0 auto auto;width:min(420px,calc(100vw - 32px));max-height:60vh;overflow:auto;padding:6px;border:1px solid var(--line);border-radius:12px;background:var(--card);box-shadow:0 12px 32px rgb(0 0 0/.22)}
#hits [role=option]{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;cursor:pointer}
#hits [role=option] .name{flex:1}
#hits [aria-selected=true]{background:var(--acc-soft)}
#hits p{padding:8px 10px 4px}
.plain{display:grid;place-items:center;width:38px;height:38px;flex:none;border:0;border-radius:var(--r);background:none;color:var(--mut)}
.plain:hover{background:var(--soft);color:var(--ink)}
.tabs{display:flex;gap:4px;padding:0 16px;overflow-x:auto;scrollbar-width:none;background:var(--card);border-bottom:1px solid var(--line);flex:none}
.tabs a{position:relative;padding:10px 8px 12px;color:var(--mut);font-size:.9375rem;text-decoration:none;white-space:nowrap}
.tabs a:hover,.tabs a[aria-current]{color:var(--ink)}
.tabs a:focus-visible{outline-offset:-3px}
.tabs a[aria-current]::after{content:"";position:absolute;inset:auto 8px 0;border-bottom:3px solid var(--acc)}

.body{flex:1;min-height:0;display:flex}
#view{flex:1;min-width:0;overflow:auto;container:view/inline-size}
.page{max-width:1360px;margin:0 auto;padding:32px 24px 56px}
.head{display:flex;flex-wrap:wrap;align-items:end;gap:4px 24px;margin-bottom:24px}
.head h2{flex:1 0 100%;font-size:1.5rem;line-height:1.25}
.head p{flex:1;min-width:240px;max-width:72ch;color:var(--mut)}
.lead{margin:32px 0 12px;font-size:1.0625rem}
.head+section>.lead{margin-top:0}
.hint,.foot{margin-top:14px;color:var(--mut);font-size:.875rem}
.foot{margin-top:40px;padding-top:16px;border-top:1px solid var(--line)}
.btn{min-height:34px;padding:4px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);font-size:.875rem;white-space:nowrap}
.btn:hover{border-color:var(--mut)}

.hero{max-width:68ch}
.hero h2{font-size:clamp(1.5rem,1.1rem + 1.6vw,2.125rem);line-height:1.2;letter-spacing:-.015em;text-wrap:balance}
.answer{margin-top:12px;font-size:1.125rem;text-wrap:pretty}
.caveat{margin-top:12px;color:var(--mut);font-size:.875rem}

.badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px 2px 6px;border-radius:99px;background:var(--soft);color:var(--guide);font-size:.8125rem;font-weight:600;white-space:nowrap}
.badge .i{width:16px;height:16px}
.badge[data-effect=stops]{background:var(--stop-soft);color:var(--stop)}
.badge[data-effect=runs]{background:var(--acc-soft);color:var(--run)}
.badge[data-effect=reports]{background:var(--report-soft);color:var(--report)}

.stages{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}
.stage{position:relative;display:flex;flex-direction:column;gap:8px;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--card)}
.stage[data-effect=none]{border-style:dashed;background:none}
.stage:not(:last-child)::after{content:"";position:absolute;z-index:1;top:22px;right:-11px;width:8px;height:8px;border:solid var(--mut);border-width:2px 2px 0 0;rotate:45deg}
.mark{display:flex;align-items:center;gap:8px}
.num{color:var(--mut);font-weight:600;font-variant-numeric:tabular-nums}
.stage h4{font-size:1rem;line-height:1.3;text-wrap:balance}
.stage p{font-size:.875rem;color:var(--mut)}
.rows{display:grid;gap:4px;align-content:start}
.rows.line{display:flex;flex-wrap:wrap}
.row{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:5px 8px;border:1px solid transparent;border-radius:8px;background:var(--soft);font-size:.875rem;line-height:1.3}
.rows.line .row{width:auto}
.row .i,.name .i,.card .i,.arrow .i{color:var(--mut)}
.row:hover,.tile:hover,.what:hover,.tag:is(button):hover,.arrow:hover,.card:hover{border-color:var(--acc)}
.more{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:.8125rem}
.stage .more{margin-top:auto;padding-top:4px}

.card{display:grid;grid-template-columns:auto 1fr;align-content:center;align-items:center;column-gap:10px;padding:8px 12px;border:1px solid var(--line);border-radius:12px;background:var(--card);line-height:1.25}
.card .i{grid-row:span 2;width:22px;height:22px}
.card .name{font-weight:600;font-size:.9375rem}
.card .sub{font-size:.75rem}
.route{display:flex;align-items:stretch}
.stop{display:flex;align-items:stretch;flex:1 1 auto}
.stop:last-child{flex:0 1 auto}
.stop .card{min-height:64px;min-width:132px;flex:0 1 auto}
.hop{position:relative;flex:1;min-width:84px;padding:0 0 22px;border:0;background:none;color:var(--acc);font-size:.8125rem;text-align:center}
.hop::before{content:"";position:absolute;inset:50% 11px auto 6px;border-top:2px solid var(--acc)}
.hop.st-documented::before{border-top-style:dashed}
.hop::after{content:"";position:absolute;top:calc(50% - 4px);right:8px;border:5px solid transparent;border-inline-start:8px solid var(--acc);border-inline-end:0}
.hop:hover{text-decoration:underline}
.sel{border-color:var(--acc)!important;box-shadow:0 0 0 2px var(--acc)}
.hop.sel{border-radius:8px}

.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:12px}
.tile{display:flex;flex-direction:column;gap:6px;padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.tile .name,.what .name{display:flex;align-items:center;gap:8px;font-weight:600;line-height:1.3}
.text{color:var(--mut);font-size:.875rem;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.tile>.sub{margin-top:auto;padding-top:4px}

.chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:24px}
.chips legend{float:left;margin-inline-end:6px;color:var(--mut);font-size:.875rem}
.chips span{display:block;padding:5px 12px;border:1px solid var(--line);border-radius:99px;background:var(--card);font-size:.875rem;cursor:pointer}
.chips input:checked+span{border-color:var(--acc);background:var(--acc-soft);font-weight:600}
.moment{position:relative;display:grid;grid-template-columns:260px minmax(0,1fr);gap:12px 28px;padding:0 0 28px 28px}
.moment::before{content:"";position:absolute;left:4px;top:7px;width:9px;height:9px;border:2px solid var(--mut);border-radius:50%;background:var(--bg)}
.moment[data-effect=stops]::before{border-color:var(--stop);background:var(--stop);border-radius:2px}
.moment:not(:last-child)::after{content:"";position:absolute;left:10px;top:26px;bottom:-1px;border-left:1px solid var(--line)}
.when h3{font-size:1rem;line-height:1.4;margin-bottom:6px}
.when p{margin-top:6px;color:var(--mut);font-size:.875rem}
.does{display:grid;gap:8px;align-content:start}
.act{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,300px);gap:8px 16px;align-items:center;padding:4px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.what{display:grid;gap:2px;padding:8px 10px;border:1px solid transparent;border-radius:9px;background:none}
.by{display:flex;flex-wrap:wrap;gap:4px;padding:4px 8px}
.tag{padding:3px 9px;border:1px solid transparent;border-radius:7px;background:var(--soft);font-size:.8125rem;line-height:1.4}
.tag b{font-weight:600}

.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:12px;background:var(--card)}
table{width:100%;border-collapse:collapse;font-size:.875rem}
th,td{padding:8px 14px;text-align:start;border-bottom:1px solid var(--line)}
tbody tr:last-child>*{border-bottom:0}
thead th{color:var(--mut);font-weight:600;white-space:nowrap}
.mid{text-align:center}
.yes{font-weight:600}
.no{color:var(--mut)}
table .row{width:auto;background:none;font-weight:600;white-space:nowrap}
.cmd{color:var(--mut)}
.gaps{display:grid;gap:12px;max-width:80ch}
.gaps li{padding:14px 16px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.gaps code{color:var(--mut)}
.guess label{display:inline-block;margin-bottom:10px}
.key{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;align-items:center;font-size:.9375rem}
.dash{display:block;width:44px;border-top:2px solid var(--acc)}
.dash.documented{border-top-style:dashed}

.flow{display:flex;flex-direction:column;height:100%;max-width:none;padding-bottom:24px}
.flow:has(>.links){height:auto;max-width:1360px}
.flow .head{margin-bottom:16px}
.head .btn{margin-inline-start:auto}
.stagebox{position:relative;flex:1;min-height:320px;overflow:hidden;border:1px solid var(--line);border-radius:14px;background:var(--bg);touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
.stagebox:focus-visible{outline-offset:-3px}
.stagebox.panning,.stagebox.panning *{cursor:grabbing}
.world{position:absolute;inset:0 auto auto 0;transform-origin:0 0}
.world svg:not(.i){position:absolute;inset:0;overflow:visible}
.world .card{position:absolute;overflow:hidden;transition:opacity .15s}
.world .card .name{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:.875rem;line-height:1.2}
.world .card.on{border:2px solid var(--acc);background:var(--acc-soft)}
.world .guest{border-style:dashed;background:var(--bg)}
.line{cursor:pointer;transition:opacity .15s}
.hit{fill:none;stroke:transparent;stroke-width:16}
.ink{fill:none;stroke:var(--mut);stroke-width:1.5;opacity:.65;marker-end:url(#tip-a)}
.line.st-documented .ink{stroke-dasharray:6 5}
.line.on .ink,.line.kept .ink,.line:hover .ink{stroke:var(--acc);stroke-width:2.25;opacity:1;marker-end:url(#tip-b)}
.line text{display:none;fill:var(--acc);font-size:12px;font-weight:600;paint-order:stroke;stroke:var(--bg);stroke-width:5px;stroke-linejoin:round}
.line.on text,.line:hover text,.tracing .line.kept text{display:block}
.tracing .line.on:not(.kept) text{display:none}
.tip-a path{fill:var(--mut)}
.tip-b path{fill:var(--acc)}
.tracing .card:not(.kept),.tracing .line:not(.kept){opacity:.28}
.tools{position:absolute;inset:auto 12px 12px auto;display:flex;align-items:center;gap:6px;cursor:default}
.tools output{min-width:4ch;color:var(--mut);font-size:.8125rem;text-align:end;font-variant-numeric:tabular-nums}

dialog{border:0;padding:0;margin:0;color:inherit;background:var(--card)}
dialog[open]{display:block;position:static;flex:0 0 min(440px,42vw);width:auto;height:auto;max-height:none;overflow:auto;overscroll-behavior:contain;border-inline-start:1px solid var(--line);padding:20px}
dialog header{display:flex;align-items:start;justify-content:space-between;gap:12px;margin-bottom:12px}
dialog header .sub{display:flex;align-items:center;gap:6px}
dialog h2{font-size:1.1875rem;line-height:1.3}
dialog h3{margin:24px 0 8px;font-size:.9375rem}
dialog .note{margin-top:10px;color:var(--mut);font-size:.875rem}
dialog .more,dialog>.rows{margin-top:12px}
.links{display:grid;gap:4px}
.arrow{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:1px solid transparent;border-radius:8px;background:var(--soft);font-size:.875rem;line-height:1.35;white-space:pre-wrap}
.arrow i{color:var(--mut);font-style:normal}
.arrow b{font-weight:600}
.proof{margin-top:8px;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.proof figcaption{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 6px 6px 12px;border-bottom:1px solid var(--line)}
.proof pre{margin:0;padding:6px 0;max-height:340px;overflow:auto;background:var(--bg);font:.78125rem/1.55 var(--mono)}
.proof pre:focus-visible{outline-offset:-3px}
.proof pre div{display:grid;grid-template-columns:4.5ch 1fr;gap:10px;padding:0 10px 0 4px;border-inline-start:3px solid transparent;color:var(--mut)}
.proof pre i{font-style:normal;text-align:end;user-select:none;-webkit-user-select:none}
.proof pre span{white-space:pre-wrap}
.proof .hl{border-color:var(--acc);background:var(--acc-soft);color:var(--ink)}
.proof>p{padding:6px 12px;border-top:1px solid var(--line)}

@container view (max-width:1180px){
.stages{grid-template-columns:1fr;gap:0}
.stage{display:grid;grid-template-rows:auto auto 1fr;grid-template-columns:200px minmax(0,1fr) minmax(0,260px);gap:4px 20px;border-radius:0;margin-top:-1px}
.stage:first-child{border-radius:14px 14px 0 0}.stage:last-child{border-radius:0 0 14px 14px}
.stage:not(:last-child)::after{inset:auto auto -5px 20px;rotate:135deg;background:var(--card)}
.stage .mark{grid-column:1;grid-row:1/4;align-self:start}
.stage h4,.stage p{grid-column:2}
.stage .rows{grid-column:3;grid-row:1/4}
.stage .more{margin:0}
}
@container view (max-width:1000px){
.route{flex-direction:column;align-items:flex-start}
.stop{flex-direction:column;width:min(100%,340px)}
.stop .card{width:100%}
.hop{flex:none;height:44px;padding:0 0 0 38px;text-align:start}
.hop::before{inset:3px auto 9px 22px;border-top:0;border-inline-start:2px solid var(--acc)}
.hop.st-documented::before{border-inline-start-style:dashed}
.hop::after{inset:auto auto 2px 18px;border:5px solid transparent;border-top:8px solid var(--acc);border-bottom:0}
.moment{grid-template-columns:1fr}
}
@container view (max-width:640px){
.stage{display:flex}
.stage .rows{width:100%}
.act{grid-template-columns:1fr}
.by{padding-top:0}
.cmd,table th:last-child:not([scope=row]){display:none}
th,td{padding:8px}
}
@media (max-width:899px){
.top{flex-wrap:wrap;padding:10px 16px;gap:8px}
h1{flex:1 1 calc(100% - 60px)}
.find{order:3;flex:1 1 120px;width:auto;min-width:0}
#theme{order:1}.seg{order:2}
kbd{display:none}
.find input{font-size:1rem}
#hits{inset-inline:auto 0}
.tabs{padding:0 8px}
.page{padding:24px 16px 40px}
.flow{padding-bottom:16px}
.flow .head{gap:8px;margin-bottom:12px}
.head .btn{margin-inline-start:0}
dialog[open]{position:fixed;inset:auto 0 0;width:100%;max-width:none;max-height:82dvh;border:0;border-radius:18px 18px 0 0;box-shadow:0 -10px 40px rgb(0 0 0/.35)}
dialog::backdrop{background:rgb(0 0 0/.45);overflow:hidden;overscroll-behavior:contain}
}
@media (pointer:coarse){.tabs a{padding-block:12px 14px}.row,.arrow,.btn{min-height:44px}.tag{min-height:32px}.seg span{padding-block:8px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
@media (forced-colors:active){.sel,.world .card.on{outline:2px solid Highlight}.seg input:checked+span,.chips input:checked+span{outline:2px solid Highlight}.proof .hl{border-color:Highlight}}
`;
