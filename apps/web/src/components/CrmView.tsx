import { forwardRef, useImperativeHandle, useRef } from 'react';

export interface CrmViewHandle {
  draw: (jpeg: Blob) => void;
}

/** The live CRM: JPEG frames from the server's headless browser, drawn onto a canvas. */
export const CrmView = forwardRef<CrmViewHandle, { live: boolean; acting: boolean; placeholder: string }>(
  function CrmView({ live, acting, placeholder }, ref) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const drawing = useRef(false);
    const pending = useRef<Blob | null>(null);

    useImperativeHandle(ref, () => ({
      draw(jpeg: Blob) {
        // Decode one frame at a time and always draw the newest; skip ones that arrive while decoding.
        pending.current = jpeg;
        if (drawing.current) return;
        drawing.current = true;
        void (async () => {
          while (pending.current) {
            const blob = pending.current;
            pending.current = null;
            try {
              const bmp = await createImageBitmap(blob);
              const c = canvas.current;
              if (c) {
                if (c.width !== bmp.width || c.height !== bmp.height) {
                  c.width = bmp.width;
                  c.height = bmp.height;
                }
                c.getContext('2d')?.drawImage(bmp, 0, 0);
              }
              bmp.close();
            } catch {
              /* a corrupt frame: skip it */
            }
          }
          drawing.current = false;
        })();
      },
    }));

    return (
      <div className={`crm ${acting ? 'crm--acting' : ''}`}>
        <canvas
          ref={canvas}
          width={1280}
          height={800}
          aria-label="Live view of the EspoCRM demo"
          role="img"
        />
        {!live && <p className="crm__placeholder">{placeholder}</p>}
      </div>
    );
  },
);
