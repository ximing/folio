import { Check, ChevronDown, Eye, EyeOff, Minus, Plus, X } from 'lucide-react';
import {
  Children,
  isValidElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export function Button({ type = 'button', className = '', ...props }: ComponentProps<'button'>) {
  return <button type={type} className={`folio-button ${className}`} {...props} />;
}

type FieldProps = Omit<ComponentProps<'input'>, 'type'>;

export function FileInput({ style, ...props }: FieldProps) {
  return <input {...props} type="file" style={{ ...style, display: 'none' }} />;
}

// Keep a real editable element for IME, browser autofill, labels and form validation.
export function Input({ type = 'text', className = 'input', ...props }: ComponentProps<'input'>) {
  const [reveal, setReveal] = useState(false);
  const password = type === 'password';
  const search = type === 'search';
  const field = (
    <input type={password && reveal ? 'text' : type} className={`folio-input ${className}`} {...props} />
  );
  if (!password && !search) return field;
  const clearable = search && Boolean(props.value) && !props.readOnly && !props.disabled;
  return (
    <span
      className="field-with-action"
      style={{ flex: props.style?.flex, maxWidth: props.style?.maxWidth }}
    >
      {field}
      {(password || clearable) && (
        <Button
          className="field-action"
          aria-label={password ? (reveal ? '隐藏密码' : '显示密码') : '清空搜索'}
          disabled={props.disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            if (password) {
              setReveal(!reveal);
              return;
            }
            const input = e.currentTarget.parentElement!.querySelector('input')!;
            input.focus();
            // Editing through the DOM preserves the same React input/change path as typing.
            input.setRangeText('', 0, input.value.length, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }}
        >
          {password ? reveal ? <EyeOff size={16} /> : <Eye size={16} /> : <X size={14} />}
        </Button>
      )}
    </span>
  );
}

export function TextArea({ className = 'textarea', ...props }: ComponentProps<'textarea'>) {
  return <textarea className={`folio-input ${className}`} {...props} />;
}

export function NumberField({ className = 'input', ...props }: FieldProps) {
  const field = useRef<HTMLInputElement>(null);
  const change = (by: number) => {
    const node = field.current!;
    node.focus();
    node.stepUp(by);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const locked = props.disabled || props.readOnly;
  const value = props.value === '' || props.value == null ? NaN : Number(props.value);
  return (
    <span className="number-field">
      <input className={`folio-input ${className}`} {...props} type="number" ref={field} />
      <span className="number-buttons">
        <Button
          disabled={locked || value <= Number(props.min)}
          aria-label="减少"
          aria-controls={props.id}
          onClick={() => change(-1)}
        >
          <Minus size={14} />
        </Button>
        <Button
          disabled={locked || value >= Number(props.max)}
          aria-label="增加"
          aria-controls={props.id}
          onClick={() => change(1)}
        >
          <Plus size={14} />
        </Button>
      </span>
    </span>
  );
}

export function Slider({ min = 0, max = 100, value, style, className = '', ...props }: FieldProps) {
  const ratio = (Number(value) - Number(min)) / (Number(max) - Number(min));
  const fill = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return (
    <input
      {...props}
      type="range"
      min={min}
      max={max}
      value={value}
      className={`folio-slider ${className}`}
      style={{ ...style, '--fill': `${fill * 100}%` } as CSSProperties}
    />
  );
}

export function CheckField({
  type = 'checkbox',
  className = '',
  ...props
}: FieldProps & { type?: 'checkbox' | 'radio' }) {
  return (
    <span className="choice-mark">
      <input type={type} className={className} {...props} />
      {type === 'checkbox' && <Check size={13} strokeWidth={3} aria-hidden />}
    </span>
  );
}

type DisclosureProps = { className?: string; summary: ReactNode; children: ReactNode };

export function Disclosure({ className, summary, children }: DisclosureProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={className}>
      <Button
        className="disclosure-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown size={15} aria-hidden />
        <span>{summary}</span>
      </Button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

type OptionProps = { value: string | number; children: ReactNode; disabled?: boolean };

export function Option({ children }: OptionProps) {
  return <>{children}</>;
}

type SelectProps = {
  id?: string;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  disabled?: boolean;
  style?: CSSProperties;
  value: string | number;
  onValueChange: (value: string) => void;
  children: ReactNode;
};

function textOf(node: ReactNode): string {
  if (isValidElement<{ children: ReactNode }>(node)) return textOf(node.props.children);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}

// The trigger retains focus. The portalled list is positioned against the viewport
// so scrolling modal bodies or the shelf's filter rail cannot clip the options.
export function Select({ children, value, onValueChange, className = 'select', ...props }: SelectProps) {
  const options = Children.toArray(children).flatMap((child) =>
    isValidElement<OptionProps>(child) && child.type === Option ? [child.props] : [],
  );
  const selected = options.findIndex((item) => String(item.value) === String(value));
  const first = options.findIndex((item) => !item.disabled);
  const [active, setActive] = useState<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef({ query: '', at: 0 });
  const id = useId();
  const open = active !== null && active < options.length && first >= 0 && !props.disabled;
  const initial = selected >= 0 && !options[selected]?.disabled ? selected : first;

  useLayoutEffect(() => {
    if (!open) {
      search.current = { query: '', at: 0 };
      return;
    }
    const anchor = trigger.current!;
    const menu = list.current!;
    // Portals sit outside .reader-shell. Copy just the menu's theme tokens.
    const theme = getComputedStyle(anchor);
    for (const token of [
      '--bg-card',
      '--text-primary',
      '--accent',
      '--accent-soft',
      '--border',
      '--border-strong',
    ]) {
      menu.style.setProperty(token, theme.getPropertyValue(token));
    }
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const above = rect.top - 14;
      const below = window.innerHeight - rect.bottom - 14;
      const flip = below < Math.min(menu.scrollHeight + 2, 304) && above > below;
      menu.style.maxHeight = Math.min(flip ? above : below, 304) + 'px';
      menu.style.minWidth = Math.min(rect.width, window.innerWidth - 16) + 'px';
      menu.style.left =
        Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = (flip ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6) + 'px';
    };
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menu.contains(target) && !anchor.contains(target)) setActive(null);
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open, options.length]);

  useLayoutEffect(() => {
    if (open && active !== null) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function choose(index: number) {
    const item = options[index];
    if (!item || item.disabled) return;
    setActive(null);
    trigger.current?.focus({ preventScroll: true });
    if (index !== selected) onValueChange(String(item.value));
  }

  function keyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Tab') {
      setActive(null);
      return;
    }
    if (e.key === 'Escape') {
      if (!open) return;
      setActive(null);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (open) choose(active!);
      else setActive(initial);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      let next = active ?? initial;
      if (open) {
        do {
          next = (next + step + options.length) % options.length;
        } while (options[next]?.disabled);
      }
      setActive(next);
    } else if (e.key === 'Home' || e.key === 'End') {
      setActive(e.key === 'Home' ? first : options.findLastIndex((item) => !item.disabled));
    } else if (e.key.length === 1 && !e.altKey) {
      const now = Date.now();
      const query = (now - search.current.at < 650 ? search.current.query : '') + e.key.toLowerCase();
      search.current = { query, at: now };
      const index = options.findIndex(
        (item) => !item.disabled && textOf(item.children).toLowerCase().includes(query),
      );
      if (index >= 0) setActive(index);
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <>
      <Button
        {...props}
        ref={trigger}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        className={`select-trigger ${className}`}
        disabled={props.disabled || first < 0}
        onKeyDown={keyDown}
        onBlur={() => setActive(null)}
        onClick={() => setActive(open ? null : initial)}
      >
        <span>{options[selected]?.children ?? '请选择'}</span>
        <ChevronDown size={15} aria-hidden />
      </Button>
      {open &&
        createPortal(
          <div
            id={id}
            ref={list}
            role="listbox"
            aria-label={props['aria-label'] ?? trigger.current?.labels?.[0]?.textContent ?? '选项'}
            className="select-list"
            onMouseDown={(e) => e.preventDefault()}
          >
            {options.map((item, index) => (
              <div
                key={item.value}
                id={`${id}-${index}`}
                role="option"
                aria-disabled={item.disabled}
                aria-selected={index === selected}
                data-active={index === active}
                onPointerMove={() => {
                  if (!item.disabled && active !== index) setActive(index);
                }}
                onClick={() => choose(index)}
              >
                <span>{item.children}</span>
                {index === selected && <Check size={15} aria-hidden />}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
