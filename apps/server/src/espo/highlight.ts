import type { Locator } from 'playwright';

/**
 * Draws a pulsing outline over the target element, then removes it.
 * The overlay is a fixed-position div on top of the page, so it never changes Espo's own DOM or layout.
 * Resolves when the highlight has finished (so the caller acts right after the user saw it).
 */
export async function highlight(target: Locator, ms = 600): Promise<boolean> {
  try {
    await target.scrollIntoViewIfNeeded({ timeout: 2000 });
    const box = await target.boundingBox({ timeout: 2000 });
    if (!box) return false;
    await target.page().evaluate(
      ({ box, ms }) => {
        const STYLE_ID = '__cva_highlight_style';
        if (!document.getElementById(STYLE_ID)) {
          const style = document.createElement('style');
          style.id = STYLE_ID;
          style.textContent = `
            @keyframes __cva_pulse {
              0%   { box-shadow: 0 0 0 0 rgba(232,120,0,.65); }
              70%  { box-shadow: 0 0 0 10px rgba(232,120,0,0); }
              100% { box-shadow: 0 0 0 0 rgba(232,120,0,0); }
            }
            .__cva_hl {
              position: fixed; pointer-events: none; z-index: 2147483647;
              border: 3px solid #e87800; border-radius: 6px;
              animation: __cva_pulse .6s ease-out infinite;
              transition: opacity .15s;
            }`;
          document.head.appendChild(style);
        }
        document.querySelectorAll('.__cva_hl').forEach((n) => n.remove());
        const pad = 4;
        const el = document.createElement('div');
        el.className = '__cva_hl';
        Object.assign(el.style, {
          left: `${box.x - pad}px`,
          top: `${box.y - pad}px`,
          width: `${box.width + pad * 2}px`,
          height: `${box.height + pad * 2}px`,
        });
        document.body.appendChild(el);
        setTimeout(() => {
          el.style.opacity = '0';
          setTimeout(() => el.remove(), 200);
        }, ms);
      },
      { box, ms },
    );
    await target.page().waitForTimeout(ms);
    return true;
  } catch {
    // Highlighting is cosmetic. Never fail an action because of it.
    return false;
  }
}
