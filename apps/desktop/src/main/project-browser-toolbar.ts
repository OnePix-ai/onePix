import type { DesktopLocale } from "./application-menu.js";

export const toolbarHeight = 48;

// This document lives in the window's own partition. Only fixed, localized
// strings are interpolated here. Page addresses arrive later as plain text.
export function browserToolbar(locale: DesktopLocale): string {
  const zh = locale === "zh-CN";
  const button = (id: string, label: string, path: string, text = "") =>
    `<button id="${id}" aria-label="${label}" title="${label}">${path ?
      `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>` : ""}${text}</button>`;
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<style>
  :root{color-scheme:light dark;--paper:light-dark(#fff,#1c1d1f);--line:light-dark(#e4e5e7,#34363b);--well:light-dark(#f3f4f6,#282a2e)}
  *{box-sizing:border-box}
  body{margin:0;background:var(--paper);color:light-dark(#24282d,#eef0f2);font:13px system-ui,sans-serif;overflow:hidden}
  nav{height:${toolbarHeight}px;display:flex;align-items:center;gap:3px;padding:0 10px;border-bottom:1px solid var(--line)}
  button{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;background:none;color:inherit;border:0;border-radius:7px;height:32px;min-width:32px;padding:0 7px;cursor:pointer}
  button:hover:enabled{background:var(--well)}
  button:active:enabled{background:var(--line)}
  button:disabled{opacity:.32;cursor:default}
  svg{fill:none;stroke:currentColor;stroke-width:1.75;stroke-linejoin:round;stroke-linecap:round;width:17px;height:17px}
  #address{flex:1;min-width:60px;padding:0 12px;line-height:31px;background:var(--well);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;unicode-bidi:isolate;border-radius:9px;margin:0 8px}
  #reset{min-width:52px;font-variant-numeric:tabular-nums}
  #network{margin-left:8px;background:var(--well);padding:0 10px}
  #network[aria-pressed=true]{color:light-dark(#126046,#83dfba);background:light-dark(#e5f6ee,#17372c)}
  #address.error{color:light-dark(#ae3e18,#ffb49a)}
</style><nav>
  ${button("back", zh ? "后退" : "Back", "M15 5l-7 7 7 7")}
  ${button("forward", zh ? "前进" : "Forward", "M9 5l7 7-7 7")}
  ${button("reload", zh ? "刷新" : "Reload", "M20 10a8 8 0 1 0 0 5M20 4v6h-6")}
  ${button("home", zh ? "返回起始页" : "Home", "M3 10l9-7 9 7v10H15v-7H9v7H3z")}
  <div id="address" role="status" dir="ltr"></div>
  ${button("minus", zh ? "缩小" : "Zoom out", "M5 12h14")}
  ${button("reset", zh ? "还原缩放" : "Reset zoom", "", "100%")}
  ${button("plus", zh ? "放大" : "Zoom in", "M5 12h14M12 5v14")}
  ${button("network", zh ? "允许联网" : "Allow network", "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18", "<span></span>")}
</nav><script>
  const get = id => document.getElementById(id);
  for (const btn of document.querySelectorAll('button')) {
    btn.onclick = () => fetch('/control/' + btn.id, {method:'POST'});
  }
  window.paint = state => {
    get('back').disabled = !state.back;
    get('forward').disabled = !state.forward;
    get('address').textContent = state.error || state.location;
    get('address').title = state.location;
    get('address').classList.toggle('error', !!state.error);
    get('reload').querySelector('path').setAttribute('d', state.loading ? 'M6 6l12 12M6 18L18 6' : 'M20 10a8 8 0 1 0 0 5M20 4v6h-6');
    get('reload').title = state.loading ? '${zh ? "停止" : "Stop"}' : '${zh ? "刷新" : "Reload"}';
    get('reload').setAttribute('aria-label',get('reload').title);
    get('reset').textContent = state.zoom + '%';
    get('minus').disabled = state.zoom <= 50;
    get('plus').disabled = state.zoom >= 200;
    get('network').setAttribute('aria-pressed', String(state.online));
    get('network').title = state.online ? '${zh ? "断开网络" : "Disconnect"}' : '${zh ? "允许联网" : "Allow network"}';
    get('network').querySelector('span').textContent = state.online ? '${zh ? "已联网" : "Online"}' : '${zh ? "离线" : "Offline"}';
  };
</script></html>`;
}
