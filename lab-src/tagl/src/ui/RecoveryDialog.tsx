import { useState } from 'react';
import { activeSequence, allClips, sequencesOf } from '../model/tabs';
import type { Project } from '../model/types';
import { autoRelink } from '../store/actions';
import { acceptRecovery, dismissRecovery, useRecovery, type Offer } from '../store/crashJournal';
import { useUI } from '../store/uiStore';
import { Modal } from './EditDialogs';

/** Nach einem Absturz: weiter mit der Sicherung oder mit einem Stand aus dem Journal? */
export function RecoveryDialog() {
  const offer = useRecovery((s) => s.offers[0]);
  return offer ? <Choice key={offer.run} offer={offer} /> : null;
}

/** «20:43:52», von einem anderen Tag mit Datum */
const time = (ms: number) => {
  const d = new Date(ms);
  return `${d.toDateString() === new Date().toDateString() ? '' : `${d.getDate()}.${d.getMonth() + 1}., `}${d.toLocaleTimeString('de-CH')}`;
};
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const contents = (p: Project) => `${count(allClips(p).length, 'Clip', 'Clips')}${sequencesOf(p).length > 1 ? ` in ${sequencesOf(p).length} Sequenzen` : ''}`;

function Choice({ offer }: { offer: Offer }) {
  const { steps, project, saved } = offer;
  const [chosen, setChosen] = useState(0);
  const other = !!saved && saved.project.id !== project.id;
  const sequence = (id: string) => (sequencesOf(project).length > 1 ? sequencesOf(project).find((s) => s.id === id)?.name : undefined);
  const accept = () => {
    if (acceptRecovery(offer, steps[chosen])) void autoRelink(false);
    else useUI.getState().toast('Dieser Stand ist beschädigt. Bitte einen früheren wählen.', 'error');
  };
  const row = (label: string, at: number, p: Project) => (
    <tr><th>{label}</th><td>{time(at)}</td><td>{other && <>«{p.name}», </>}{contents(p)}</td></tr>
  );
  return (
    <Modal title="Tagl wurde nicht normal beendet" onOk={accept}>
      <p>{!saved ? 'Im Journal liegt ein Projekt, das noch nicht automatisch gesichert war.' : other ? 'Im Journal liegt ein anderes Projekt als in der automatischen Sicherung, die jetzt offen ist.' : 'Das Journal reicht weiter als die automatische Sicherung, die jetzt offen ist.'}</p>
      <table className="recovery"><tbody>
        {saved && row('Sicherung', saved.at, saved.project)}
        {row('Journal', steps[0].at, project)}
      </tbody></table>
      <label className="recovery-steps">
        {saved && !other ? 'Schritte seit der Sicherung' : 'Letzte Schritte'} ({steps.length})
        <select size={Math.max(2, Math.min(7, steps.length))} value={chosen} autoFocus onChange={(e) => setChosen(+e.target.value)}>
          {steps.map((s, i) => <option key={i} value={i}>{[time(s.at), s.ops, sequence(s.sequence)].filter(Boolean).join(' · ')}</option>)}
        </select>
      </label>
      <p className="dim small">Übernommen wird das Projekt nach dem gewählten Schritt. Strg+Z führt danach zurück zum jetzigen Stand.</p>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => dismissRecovery(offer)}>Journal verwerfen</button>
        <button type="submit" className="btn primary">Stand übernehmen</button>
      </div>
    </Modal>
  );
}
