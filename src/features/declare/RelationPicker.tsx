import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { RELATION_CODES, type RelationCode } from '../../lib/relations/catalog';

/** Liste des relations du catalogue, libellés traduits ; forPerson : nom de la fiche pour qui l'on déclare. */
export default function RelationPicker({ onPick, forPerson }: { onPick: (code: RelationCode) => void; forPerson?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <fieldset className="relation-picker">
      <legend>
        {forPerson ? (
          <Trans i18nKey="declare.chooseRelationFor" components={{ name: <>{forPerson}</> }} />
        ) : (
          t('declare.chooseRelation')
        )}
      </legend>
      {RELATION_CODES.map((code) => (
        <button key={code} type="button" onClick={() => onPick(code)}>
          {t(`relation.${code}`)}
        </button>
      ))}
    </fieldset>
  );
}
