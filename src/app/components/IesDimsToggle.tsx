/**
 * Переключатель «Размеры в IES: корпус / отверстие» — что пишется в строку размеров IES при сохранении.
 * Выбор общий для «Сохранить как» и пакета, запоминается (user.ts, getIesDims).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getIesDims, setIesDims } from '../user';
import type { IesDims } from '../../core/index';

export function IesDimsToggle({ disabled = false, compact = false }: { disabled?: boolean; compact?: boolean }) {
  const { t } = useTranslation();
  const [v, setV] = useState<IesDims>(getIesDims);
  const set = (d: IesDims) => {
    setV(d);
    setIesDims(d);
  };
  return (
    <span className="iesdims" title={compact ? `${t('iesDims.label')}. ${t('iesDims.hint')}` : t('iesDims.hint')}>
      {!compact && <span className="iesdims-l">{t('iesDims.label')}</span>}
      <span className="seg small" role="group" aria-label={t('iesDims.label')}>
        {(['housing', 'luminous'] as const).map((d) => (
          <button key={d} className={v === d ? 'on' : ''} aria-pressed={v === d} disabled={disabled} onClick={() => set(d)}>
            {t(`iesDims.${d}`)}
          </button>
        ))}
      </span>
    </span>
  );
}
