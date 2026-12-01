import { CircleHelp } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useT } from '../i18n';

const GAP = 8;
const MARGIN = 16;

/** Splits a catalog text on blank lines so help texts can have paragraphs. */
function paragraphs(content: ReactNode): ReactNode {
  if (typeof content !== 'string') return content;
  return content.split(/\n\s*\n/).map((p, i) => <p key={i}>{p}</p>);
}

/**
 * A (?) button that opens a short explanation of the current page, drawer or tab.
 * The popover is `position: fixed` so the drawer's overflow never clips it, and Esc closes
 * only the popover (captured before the drawer's own Esc handler).
 */
export function HelpPopover({ title, children }: { title: string; children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
  }, []);

  const place = useCallback(() => {
    const btn = btnRef.current?.getBoundingClientRect();
    const pop = popRef.current;
    if (!btn || !pop) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const left = Math.max(MARGIN, Math.min(btn.left, vw - w - MARGIN));
    const below = btn.bottom + GAP;
    const top = below + h > vh - MARGIN && btn.top - GAP - h >= MARGIN ? btn.top - GAP - h : below;
    setStyle({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setStyle({ visibility: 'hidden' });
      return;
    }
    place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close(true);
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      close(false);
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, close, place]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="icon-btn help-btn"
        aria-label={t('common.helpFor', { name: title })}
        title={t('common.help')}
        aria-expanded={open}
        aria-controls={open ? `${id}-pop` : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <CircleHelp size={18} />
      </button>
      {open && (
        <div
          ref={popRef}
          id={`${id}-pop`}
          className="help-pop"
          role="dialog"
          aria-labelledby={`${id}-title`}
          style={style}
        >
          <div id={`${id}-title`} className="help-pop-title">
            <CircleHelp size={16} />
            {title}
          </div>
          <div className="help-pop-body">{paragraphs(children)}</div>
        </div>
      )}
    </>
  );
}
