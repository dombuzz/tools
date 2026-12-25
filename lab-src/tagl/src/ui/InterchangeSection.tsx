/**
 * Schnittliste im Export-Dialog: EDL je Spur für Schnittplätze (Sony Hive, Premiere, Resolve …) und OpenTimelineIO für die ganze Sequenz. Darunter
 * steht Stelle für Stelle, was die beiden Formate nicht oder nur ungefähr wiedergeben.
 */
import { useMemo, useState } from 'react';
import { exportEdls, exportOtio, type EdlFile } from '../model/interchange';
import { countLosses, type Loss, type LossKind } from '../model/losses';
import { trackLabel } from '../model/tracks';
import { exportEdlFile, exportOtioFile } from '../store/actions';
import { useProject } from '../store/projectStore';

const HEADS: readonly [LossKind, string][] = [['near', 'Angenähert'], ['left', 'Nicht enthalten']];
const count = (l: readonly Loss[]) => HEADS.flatMap(([kind, head]) => (countLosses(l, kind) ? [`${countLosses(l, kind)} ${head.toLowerCase()}`] : [])).join(', ') || 'alles enthalten';
const keyOf = (f: EdlFile) => `${f.trackId}/${f.layer}`;

export function InterchangeSection() {
  const p = useProject((s) => s.project);
  const nested = Object.values(p.clips).some((c) => c.kind === 'sequence');
  const [flat, setFlat] = useState(true);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  // V1, V2 …, A1, A2 …, nur Spuren mit Material; vorgewählt ist die erste
  const files = useMemo(() => exportEdls(p, { flat }), [p, flat]);
  const otio = useMemo(() => exportOtio(p), [p]);
  const file = files.find((f) => keyOf(f) === key) ?? files[0];
  // Spuren mit Clips, von denen keiner in eine EDL passt (Titel, Untertitel …)
  const none = p.tracks.filter((t) => !files.some((f) => f.trackId === t.id) && Object.values(p.clips).some((c) => c.trackId === t.id)).map((t) => `${trackLabel(p, t.id)} «${t.name}»`);
  const name = file ? `${trackLabel(p, file.trackId)}${file.layer > 1 ? `, Ebene ${file.layer}` : ''}` : '';
  return (
    <div className="interchange">
      <div className="field-row">
        <label>Schnittliste</label>
        <select value={file ? keyOf(file) : ''} disabled={!file} onChange={(e) => setKey(e.target.value)} aria-label="Spur für EDL">
          {files.map((f) => <option key={keyOf(f)} value={keyOf(f)}>{trackLabel(p, f.trackId)} · {f.trackName}{f.layer > 1 ? ` · Ebene ${f.layer}` : ''}</option>)}
          {!file && <option value="">Kein Material</option>}
        </select>
        <button type="button" className="btn small" disabled={!file} title="CMX3600, nur diese Spur" onClick={() => file && exportEdlFile(file.trackId, { flat, layer: file.layer })}>EDL (.edl)</button>
        <button type="button" className="btn small" disabled={!otio.clips} title="OpenTimelineIO, alle Spuren; verschachtelte Sequenzen bleiben als solche erhalten" onClick={() => exportOtioFile()}>OTIO (.otio)</button>
      </div>
      {nested && (
        <label className="check-inline" title="An ihrer Stelle stehen in der EDL die Clips, die darin zu sehen oder zu hören sind. Liegen mehrere Spuren übereinander, gibt es je Ebene eine EDL. Sonst steht die Sequenz als Kommentar da.">
          <input type="checkbox" checked={flat} onChange={(e) => setFlat(e.target.checked)} /> Verschachtelte Sequenzen in der EDL auflösen
        </label>
      )}
      {(!!file?.losses.length || otio.losses.length > 0 || none.length > 0) && (
        <details className="losses" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>Was nicht mitkommt · {file && <>EDL {name}: {count(file.losses)} · </>}OTIO: {count(otio.losses)}</summary>
          {file && <LossList title={`EDL ${name}`} losses={file.losses} />}
          {none.length > 0 && <p className="dim">Für diese Spuren gibt es keine EDL: {none.join(', ')}</p>}
          <LossList title="OTIO" losses={otio.losses} />
        </details>
      )}
    </div>
  );
}

function LossList({ title, losses }: { title: string; losses: Loss[] }) {
  if (!losses.length) return null;
  return (
    <section>
      {HEADS.map(([kind, head]) => {
        const list = losses.filter((l) => l.kind === kind);
        return list.length > 0 && (
          <div key={kind}>
            <h5>{title} · {head}</h5>
            <ul>
              {list.map((l) => (
                <li key={l.what}>
                  {l.count > 2 ? <details><summary>{l.count} {l.label}</summary><ol>{l.places.map((x, i) => <li key={i}>{x}</li>)}</ol></details> : <>{l.count} {l.label}<span className="dim"> {l.places.join(', ')}</span></>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
