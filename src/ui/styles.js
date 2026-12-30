export const CSS = `
:host{all:initial}
*{box-sizing:border-box;margin:0}
.r{--fg:#f4f6f8;--mut:#bac2cc;--line:#ffffff1f;--edge:#ffffff66;--hov:#ffffff1a;--ac:#5fe3b3;--err:#ff8f86;--glass:#14171cd9;font:12.5px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg);color-scheme:dark}
button,select,input{font:inherit;color:inherit}
button{cursor:pointer;border:0;background:none;padding:0}
button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--ac);outline-offset:-2px}
.menu:focus{outline:none}
svg{display:block;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.glass{background:var(--glass);-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4);border:1px solid var(--line);box-shadow:0 4px 18px #0005}
.pin{position:absolute;left:0;top:0;transform-origin:0 0;z-index:2147483646}
.cap{display:flex;height:36px;border-radius:12px}
.pin .cap{transition:background-color .15s}
.pin.idle:not(:focus-within,.open) .cap{background:#14171cb8}
.go{position:relative;display:grid;place-items:center;width:38px;border-radius:11px 0 0 11px}
.more{display:grid;place-items:center;width:24px;border-radius:0 11px 11px 0;color:var(--mut)}
.more svg{width:13px;height:13px;stroke-width:2.2;transition:transform .15s}
.more[aria-expanded=true] svg{transform:rotate(180deg)}
.go:hover,.more:hover{background:var(--hov);color:var(--fg)}
.pin .go,.pin .more,.dock>.cap .go{transition:background-color .15s,color .15s}.pin .go:hover,.pin .more:hover,.dock>.cap .go:hover{background:#08090ce0}
.pin .more{box-shadow:inset 1px 0 var(--line)}
.pin .go>svg:first-child{transition:transform .15s}.pin .go:hover>svg:first-child{transform:scale(1.12)}
.go .a{transition:transform .18s}.go:hover .a{transform:translateY(1.5px)}
.go .ring{position:absolute;inset:3px 4px;width:30px;height:28px;stroke:var(--ac);stroke-width:2;transform:rotate(-90deg)}
.go .ring circle:first-child{stroke:var(--line)}
.go .ring circle:last-child{transition:stroke-dashoffset .3s}
.busy>.cap .go>svg:first-child{width:14px;height:14px}
.spin .ring{animation:s 1s linear infinite}
.rec>.cap .go svg:first-child{stroke:var(--err)}.rec>.cap .go svg:first-child path:last-child{fill:var(--err)}
.ok>.cap .go{color:var(--ac)}.bad>.cap .go{color:var(--err)}
@keyframes s{to{transform:rotate(270deg)}}
@media(prefers-reduced-motion:reduce){.dock.on>.cap svg path:last-child{animation:none!important}*{transition:none!important}.spin .ring{animation-duration:3s}}
.menu{position:absolute;right:0;top:42px;width:212px;padding:5px;border-radius:12px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.menu.up{top:auto;bottom:42px}
.dock{position:fixed;right:14px;bottom:14px;transform:scale(var(--k,1));transform-origin:100% 100%;z-index:2147483647}
.dock>.cap{width:max-content;height:32px;margin-left:auto;border-radius:16px}
.dock>.cap .go{display:flex;align-items:center;gap:6px;width:auto;padding:0 12px 0 9px;border-radius:15px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}
.dock>.cap svg{width:16px;height:16px}.dock.down>.cap svg{color:var(--ac)}.dock.bad>.cap .go{color:var(--fg)}.dock.bad>.cap svg{color:var(--err)}
.dock.on>.cap svg path:last-child{animation:b 1.6s ease-in-out infinite}
@keyframes b{50%{opacity:.25}}
.dock .menu{top:auto;bottom:42px;width:236px;max-height:min(300px,70vh)}
.dock .menu.panel{width:min(318px,calc(100vw - 28px));max-height:min(420px,70vh);padding-top:0}
.top{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:8px;margin:0 -5px;padding:8px 8px 6px 13px;background:#1c2026}
.top b{flex:1;font-weight:600}.top button{width:24px;height:24px;border-radius:7px;color:var(--mut)}.top button:hover{background:var(--hov);color:var(--fg)}
.card{display:grid;grid-template-columns:96px minmax(0,1fr) auto;gap:0 9px;align-items:center;padding:5px;border-radius:9px}
.card:hover,.card.cur{background:var(--hov)}
.card .sub{grid-column:1/-1;margin-top:4px}
.card .cap{height:32px;box-shadow:none;border:0;background:none}
.card .go{width:32px;border-radius:9px}.card .go .ring{inset:1px}
.th{position:relative;width:96px;height:54px;border-radius:7px;overflow:hidden;background:#000;color:var(--mut)}
.th canvas,.th img{width:100%;height:100%;object-fit:contain;display:block}
.th svg{position:absolute;inset:0;margin:auto}
.th i{position:absolute;right:3px;bottom:3px;padding:0 4px;border-radius:4px;background:#000c;color:#fff;font:600 10.5px/15px system-ui}
.name{font-weight:500;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.meta{font-size:11px;color:var(--mut);font-variant-numeric:tabular-nums}
.mark{position:absolute;left:0;top:0;z-index:2147483645;pointer-events:none;border:3px solid var(--ac);border-radius:8px;box-shadow:0 0 0 2px #0008,0 0 0 9999px #0006}
.i{display:flex;align-items:baseline;gap:8px;width:100%;padding:6px 8px;border-radius:7px;text-align:left}
.i b{flex:1;min-width:0;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.i small,.n{font-size:11px;color:var(--mut);font-variant-numeric:tabular-nums}
.i small{white-space:nowrap}.i .d{white-space:normal;overflow-wrap:anywhere}
button.i{flex-wrap:wrap;row-gap:0}button.i b{flex:1 0 auto;max-width:100%}.i small:empty{display:none}
.i:has(.d:not(:empty)){flex-wrap:wrap;row-gap:0}.i .d{flex-basis:100%}.i .d:empty{display:none}
button.i:hover,label.i:hover{background:var(--hov)}
label.i{cursor:pointer;align-items:center}
.sel select{flex:0 0 66%;width:66%;min-width:0;text-overflow:ellipsis;cursor:pointer}.sel{padding-top:4px;padding-bottom:4px}label.sel:hover{background:none}
.n{padding:4px 8px 6px;overflow-wrap:anywhere}.n.bad{color:var(--err)}
hr{border:0;border-top:1px solid var(--line);margin:4px 8px}
.bar{height:3px;border-radius:2px;background:var(--line);margin:2px 8px 4px;overflow:hidden}.bar i{display:block;height:100%;background:var(--ac)}
.act{display:flex;gap:2px;padding-bottom:2px}.act button{flex:1;padding:5px 6px;border-radius:7px}.act button:hover{background:var(--hov)}
input[type=checkbox]{accent-color:var(--ac);margin:0}
input[type=text]{width:100%;border:1px solid var(--edge);border-radius:7px;background:#0004;padding:4px 7px;text-overflow:ellipsis}.fr{padding:3px 3px 5px}
input[type=number]{width:62px;border:1px solid var(--edge);border-radius:6px;background:#0004;padding:2px 5px}
select{width:100%;border:1px solid var(--edge);border-radius:7px;background:#23272e;padding:4px 6px}
.toasts{position:fixed;left:50%;bottom:20px;transform:translateX(-50%) scale(var(--k,1));transform-origin:50% 100%;z-index:2147483647;display:grid;gap:6px;justify-items:center;pointer-events:none}
.toast{padding:8px 13px;border-radius:11px;width:max-content;max-width:min(340px,90vw)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.notice{display:flex;align-items:center;gap:8px;pointer-events:auto}.notice button{padding:4px 9px;border-radius:7px;color:var(--mut)}.notice button:hover{background:var(--hov);color:var(--fg)}.notice .primary{background:var(--ac);color:#10231c;font-weight:600}.notice .primary:hover{background:var(--ac);color:#10231c;filter:brightness(1.1)}
@media(max-width:680px){.toasts{bottom:56px}}
@media(pointer:coarse){.cap{height:44px}.go{width:46px}.more{width:38px}.menu{top:50px;width:236px}.menu.up,.dock .menu{bottom:50px}.dock>.cap{height:44px;border-radius:22px}.dock>.cap .go{width:auto;padding:0 16px 0 13px;border-radius:21px}.card .cap{height:44px}.card .go{width:40px}.i{padding:11px 9px}.act button{padding:10px 6px}.top button{width:40px;height:40px}}
@media(pointer:coarse) and (max-width:680px){.toasts{bottom:68px}}
@media(forced-colors:active){.glass,.card,.toast{border:1px solid CanvasText}}
@media print{.r{display:none}}
[hidden]{display:none!important}`;
