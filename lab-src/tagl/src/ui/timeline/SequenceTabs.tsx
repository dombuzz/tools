/**
 * Tabs der Sequenzen über der Timeline: Klick öffnet, Doppelklick benennt um, Rechtsklick zeigt alles Weitere. In die Timeline gezogen
 * wird eine Sequenz zu einem Clip der offenen. Um die offene in eine andere zu legen, beim Ziehen kurz auf deren Tab warten: Er öffnet sich.
 */
import { useEffect, useRef, useState } from 'react';
import { activeSequence, sequencesOf } from '../../model/tabs';
import type { Sequence } from '../../model/types';
import { appendAtPlayhead } from '../../store/actions';
import { dnd, DND_MIME } from '../../store/dnd';
import { nestRefusal } from '../../store/editing';
import { useProject } from '../../store/projectStore';
import { closeSequence, deleteSequence, duplicateSequence, newSequence, openSequence, renameSequence } from '../../store/sequences';
import { useUI, type MenuItem } from '../../store/uiStore';
import { Icon } from '../Icon';
import { SEP } from './menus';

/** So lange (ms) muss etwas Gezogenes über einem Tab ruhen, bis er sich öffnet */
const SPRING_MS = 600;

export function SequenceTabs() {
  const list = useProject((s) => sequencesOf(s.project));
  const active = useProject((s) => activeSequence(s.project).id);
  const [editing, setEditing] = useState<string | null>(null);
  const open = list.filter((s) => !s.closed);
  const bar = useRef<HTMLDivElement>(null);
  const spring = useRef<{ id: string; timer: number } | null>(null);
  const relax = () => {
    clearTimeout(spring.current?.timer);
    spring.current = null;
  };
  // `void`: neuere Browser geben hier ein Promise zurück, das React für eine Aufräumfunktion hielte
  useEffect(() => void bar.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [active, open.length]);

  const menu = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    useUI.setState({ menu: { x: e.clientX, y: e.clientY, items } });
  };
  const tabMenu = (s: Sequence): MenuItem[] => [
    { label: 'Umbenennen', keys: 'Doppelklick', run: () => setEditing(s.id) },
    { label: 'Duplizieren', run: () => duplicateSequence(s.id) },
    { label: 'Am Playhead in die offene Sequenz einsetzen', disabled: !!nestRefusal(useProject.getState().project, s.id), run: () => void appendAtPlayhead({ type: 'sequence', sequenceId: s.id }) },
    SEP,
    { label: 'Tab schliessen (bleibt im Projekt)', disabled: open.length < 2, run: () => closeSequence(s.id) },
    { label: 'Sequenz löschen', disabled: list.length < 2, run: () => deleteSequence(s.id) },
  ];
  const all = (): MenuItem[] => list.map((s) => ({ label: s.closed ? `${s.name} (geschlossen)` : s.name, checked: s.id === active, run: () => openSequence(s.id) }));

  return (
    <div className="seq-bar">
      <div className="seq-tabs" role="tablist" aria-label="Sequenzen" ref={bar}>
        {open.map((s) => (
          <div
            key={s.id}
            className="seq-tab"
            draggable={editing !== s.id}
            onDragStart={(e) => {
              dnd.payload = { type: 'sequence', sequenceId: s.id };
              e.dataTransfer.setData(DND_MIME, s.id);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onDragEnd={() => {
              dnd.payload = null;
              relax();
            }}
            onDragOver={() => {
              if (!dnd.payload || s.id === active || spring.current?.id === s.id) return;
              relax();
              spring.current = { id: s.id, timer: window.setTimeout(() => openSequence(s.id), SPRING_MS) };
            }}
            onDragLeave={relax}
          >
            {editing === s.id ? (
              <NameField name={s.name} onDone={(name) => { setEditing(null); if (name !== null && name !== s.name) renameSequence(s.id, name); }} />
            ) : (
              // kein <button>: aus einem solchen heraus lässt Firefox nichts ziehen
              <div
                role="tab"
                tabIndex={0}
                aria-selected={s.id === active}
                title={`${s.name}\nIn die Timeline ziehen: als Clip einsetzen · Doppelklick: umbenennen · Rechtsklick: duplizieren, schliessen, löschen`}
                onClick={() => openSequence(s.id)}
                onDoubleClick={() => setEditing(s.id)}
                onAuxClick={(e) => e.button === 1 && closeSequence(s.id)}
                onContextMenu={(e) => menu(e, tabMenu(s))}
                onKeyDown={(e) => e.key === 'Enter' && openSequence(s.id)} // die Leertaste bleibt überall die Wiedergabe
              >
                {s.name}
              </div>
            )}
            {open.length > 1 && <button className="seq-x" aria-label={`Tab «${s.name}» schliessen`} title="Tab schliessen; die Sequenz bleibt im Projekt" onClick={() => closeSequence(s.id)}>×</button>}
          </div>
        ))}
      </div>
      <button className="icon-btn" aria-label="Neue Sequenz" title="Neue Sequenz im Format der offenen" onClick={() => newSequence()}><Icon name="plus" size={12} /></button>
      {list.length > 1 && <button className="icon-btn" aria-label="Alle Sequenzen" aria-haspopup="menu" title="Alle Sequenzen des Projekts, auch geschlossene" onClick={(e) => menu(e, all())}>▾</button>}
    </div>
  );
}

function NameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(name);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return; // Enter und das folgende Verlassen des Felds
    done.current = true;
    onDone(v?.trim() ? v.trim() : null);
  };
  return (
    <input
      autoFocus aria-label="Name der Sequenz" value={text} size={Math.max(6, text.length)} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={() => finish(text)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(text);
        if (e.key === 'Escape') finish(null);
        e.stopPropagation();
      }}
    />
  );
}
