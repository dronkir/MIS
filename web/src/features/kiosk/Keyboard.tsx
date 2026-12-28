import s from './kiosk.module.css';

const RU = ['йцукенгшщзхъ', 'фывапролджэё', 'ячсмитьбю'];
const EN = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const DIGITS = '1234567890';

/**
 * Своя клавиатура: в режиме киоска браузер системную часто не показывает, а если показывает, она закрывает
 * половину экрана и даёт выйти в настройки устройства. Обычная клавиатура тоже работает: это настоящие поля.
 */
export function Keyboard({ latin, onKey, onBackspace, capital }: { latin?: boolean; onKey: (ch: string) => void; onBackspace: () => void; capital: boolean }) {
  const rows = latin ? EN : RU;
  const up = (c: string) => (capital && !latin ? c.toUpperCase() : c);
  const key = (c: string) => (
    <button key={c} type="button" className={s.key} onClick={() => onKey(up(c))}>
      {up(c)}
    </button>
  );
  return (
    <div className={s.keyboard} aria-label="Клавиатура" role="group">
      <div>{[...DIGITS].map(key)}</div>
      {rows.map((r, i) => (
        <div key={r}>
          {[...r].map(key)}
          {i === 2 && (
            <button type="button" className={`${s.key} ${s.wide}`} aria-label="Стереть" onClick={onBackspace}>
              ⌫
            </button>
          )}
        </div>
      ))}
      <div>
        {(latin ? ['@', '.', '-', '_'] : ['.', ',', '-', '/']).map(key)}
        {!latin && (
          <button type="button" className={`${s.key} ${s.space}`} onClick={() => onKey(' ')}>
            Пробел
          </button>
        )}
      </div>
    </div>
  );
}

export function Keypad({ onKey, onBackspace }: { onKey: (ch: string) => void; onBackspace: () => void }) {
  return (
    <div className={s.keypad} aria-label="Цифры" role="group">
      {[...'123456789'].map((c) => (
        <button key={c} type="button" className={s.key} onClick={() => onKey(c)}>
          {c}
        </button>
      ))}
      <span />
      <button type="button" className={s.key} onClick={() => onKey('0')}>
        0
      </button>
      <button type="button" className={s.key} aria-label="Стереть" onClick={onBackspace}>
        ⌫
      </button>
    </div>
  );
}
