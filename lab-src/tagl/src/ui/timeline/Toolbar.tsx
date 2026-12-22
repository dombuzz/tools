import { MAX_PPF, MIN_PPF, useUI } from '../../store/uiStore';
import { TOOLS } from '../../store/tools';
import { commands } from '../../store/commands';
import { keyLabel } from '../../store/keys';
import { timelineApi } from '../../store/timelineApi';
import { useTransport } from '../../store/transportStore';
import { Icon, type IconName } from '../Icon';
import { trackItems } from './menus';

/** Knopf zu einem Befehl; Tooltip mit Kürzel. `opt`: fällt in schmalen Monitoren weg */
export function CmdButton({ id, icon, title, on, disabled, opt }: { id: string; icon: IconName; title?: string; on?: boolean; disabled?: boolean; opt?: boolean }) {
  const c = commands.get(id);
  const key = keyLabel(c?.key);
  return (
    <button className={`icon-btn${on ? ' active' : ''}${opt ? ' opt' : ''}`} disabled={disabled} title={`${title ?? c?.label}${key ? ` (${key})` : ''}`} aria-pressed={on} onClick={() => commands.exec(id)}>
      <Icon name={icon} />
    </button>
  );
}

export function Toolbar() {
  const tool = useUI((s) => s.tool);
  const ppf = useUI((s) => s.pxPerFrame);
  const snapping = useUI((s) => s.snapping);
  const linkSel = useUI((s) => s.linkSel);
  const follow = useTransport((s) => s.follow);
  return (
    <div className="tl-toolbar">
      <div className="tools" role="toolbar" aria-label="Werkzeuge">
        {TOOLS.map((t) => (
          <button key={t.id} className={`icon-btn${tool === t.id ? ' active' : ''}`} aria-pressed={tool === t.id} title={`${t.label} (${keyLabel(t.key)})\n${t.hint}`} onClick={() => useUI.getState().setTool(t.id)}>
            <Icon name={t.icon} />
          </button>
        ))}
      </div>
      <span className="sep" />
      <CmdButton id="view.snapping" icon="magnet" on={snapping} title="In Timeline einrasten" />
      <CmdButton id="view.linkSel" icon="link" on={linkSel} title="Verknüpfte Auswahl: Bild und Ton gemeinsam wählen" />
      <CmdButton id="marker.add" icon="marker" title="Marke am Playhead setzen" />
      <span className="sep" />
      <button
        className="btn small"
        title="Spuren hinzufügen oder aufräumen"
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          useUI.setState({ menu: { x: r.left, y: r.bottom + 2, items: trackItems() } });
        }}
      >
        <Icon name="plus" size={12} /> Spur
      </button>
      <CmdButton id="transport.follow" icon="follow" on={follow} title="Timeline folgt dem Playhead während der Wiedergabe" />
      <div className="spacer" />
      <CmdButton id="view.zoomOut" icon="zoomOut" title="Timeline verkleinern" />
      <input type="range" className="zoom" aria-label="Zoom der Timeline" min={Math.log(MIN_PPF)} max={Math.log(MAX_PPF)} step={0.01} value={Math.log(ppf)} onChange={(e) => timelineApi.zoomBy(Math.exp(parseFloat(e.target.value)) / useUI.getState().pxPerFrame)} />
      <CmdButton id="view.zoomIn" icon="zoomIn" title="Timeline vergrössern" />
      <CmdButton id="view.zoomFit" icon="fit" title="Ganze Sequenz zeigen, nochmals: zurück" />
    </div>
  );
}
