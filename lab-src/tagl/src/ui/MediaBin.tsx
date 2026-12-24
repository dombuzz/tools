import { CaptionIO } from './CaptionIO';
import { addCaptionAtPlayhead, downloadBlob } from '../store/actions';
import { useEffect, useRef, useState } from 'react';
import { useProject } from '../store/projectStore';
import { useUI } from '../store/uiStore';
import { useRuntimeVersion, getRuntime, isOnline } from '../engine/mediaRegistry';
import { openInSource } from '../store/sourceActions';
import { appendAtPlayhead, pickAndImport, removeAsset } from '../store/actions';
import { applyTransition } from '../store/editing';
import { Panel } from './Panel';
import { dnd, DND_MIME, type DragPayload } from '../store/dnd';
import { LOWER_THIRD_PRESETS } from '../model/defaults';
import { CUT_TRANSITIONS, TRANSITION_LABELS, TRANSITION_NAMES, type CutTransition } from '../model/transitions';
import type { Asset, LowerThirdTemplateId } from '../model/types';
import { framesToTimecode } from '../model/timecode';
import { Icon, type IconName } from './Icon';
import { useTemplates } from '../store/templateStore';

const KIND_ICON: Record<Asset['kind'], IconName> = { video: 'film', audio: 'music', image: 'image' };

function dragProps(payload: DragPayload) {
  return {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      dnd.payload = payload;
      e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
      e.dataTransfer.effectAllowed = 'copy';
    },
    onDragEnd: () => {
      dnd.payload = null;
    },
  };
}

const TRANSITION_ICON: Record<CutTransition, IconName> = { dissolve: 'dissolve', dipToBlack: 'dip', wipeLeft: 'wipeLeft', wipeRight: 'wipeRight', zoom: 'crossZoom', blurDissolve: 'blurDissolve' };

/** Kachel eines Übergangs: auf einen Schnitt ziehen, oder anklicken für den gewählten Schnitt */
function TransitionTile({ kind }: { kind: CutTransition }) {
  const apply = () => applyTransition('video', kind);
  return (
    <div
      className="tr-tile"
      data-transition={kind}
      role="button"
      tabIndex={0}
      title={`${TRANSITION_LABELS[kind]}: auf einen Schnitt ziehen. Klick: am gewählten Schnitt bzw. beim Playhead anwenden${kind === 'dissolve' ? ' (Strg+D, Ton: Strg+Umschalt+D)' : ''}`}
      draggable
      onDragStart={(e) => {
        dnd.transition = { type: 'transition', kind };
        e.dataTransfer.setData(DND_MIME, JSON.stringify(dnd.transition));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDragEnd={() => void (dnd.transition = null)}
      onClick={apply}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        apply();
      }}
    >
      <Icon name={TRANSITION_ICON[kind]} size={22} />
      <span>{TRANSITION_NAMES[kind]}</span>
    </div>
  );
}

function AssetItem({ asset }: { asset: Asset }) {
  useRuntimeVersion((s) => s.v);
  const fps = useProject((s) => s.project.fps);
  const rt = getRuntime(asset.id);
  const online = isOnline(asset.id);
  const payload: DragPayload = { type: 'asset', assetId: asset.id };
  return (
    <div data-asset={asset.id} className={`asset ${online ? '' : 'offline'}`} {...(online ? dragProps(payload) : {})} onDoubleClick={() => online && openInSource(asset.id)} onContextMenu={(e) => {
      e.preventDefault();
      useUI.setState({ menu: { x: e.clientX, y: e.clientY, items: [
        { label: 'Im Quellmonitor öffnen', keys: 'Doppelklick', disabled: !online, run: () => openInSource(asset.id) },
        { label: 'Am Playhead an freier Stelle einfügen', disabled: !online, run: () => void appendAtPlayhead(payload) },
        ...(asset.kept ? [{ label: 'Als Datei sichern', disabled: !online, run: () => downloadBlob(getRuntime(asset.id)!.file, asset.name) }] : []),
        { sep: true },
        { label: 'Aus Projekt entfernen', run: () => removeAsset(asset.id) },
      ] } });
    }} title={online ? 'Auf die Timeline ziehen (überschreibt; mit Strg einfügen) · Doppelklick öffnet im Quellmonitor' : 'Datei fehlt – über „Medien verknüpfen“ neu verbinden'}>
      <div className="thumb" style={rt?.thumb ? { backgroundImage: `url(${rt.thumb})` } : undefined}>
        {!rt?.thumb && <Icon name={KIND_ICON[asset.kind]} size={20} />}
      </div>
      <div className="info">
        <div className="name">{asset.name}</div>
        <div className="sub">
          <Icon name={KIND_ICON[asset.kind]} size={11} />
          {asset.duration !== undefined ? framesToTimecode(Math.round(asset.duration * fps), fps) : asset.width ? `${asset.width}×${asset.height}` : ''}
          {!online && <span className="badge">offline</span>}
        </div>
      </div>
      <button className="icon-btn" title="Am Playhead an der nächsten freien Stelle einfügen" disabled={!online} onClick={() => appendAtPlayhead(payload)}>
        <Icon name="plus" size={14} />
      </button>
      <button className="icon-btn" title="Aus Projekt entfernen" onClick={() => removeAsset(asset.id)}>
        <Icon name="trash" size={14} />
      </button>
    </div>
  );
}

export function MediaBin() {
  const assets = useProject((s) => s.project.assets);
  const [tab, setTab] = useState<'media' | 'graphics'>('media');
  const [find, setFind] = useState('');
  const findRef = useRef<HTMLInputElement>(null);
  const findMedia = useUI((s) => s.findMedia);
  useEffect(() => {
    if (!findMedia) return;
    setTab('media');
    setTimeout(() => findRef.current?.select(), 0);
  }, [findMedia]);
  const reveal = useUI((s) => s.revealAsset);
  useEffect(() => {
    if (!reveal) return;
    setTab('media');
    setFind('');
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`.media-bin [data-asset="${reveal}"]`);
      el?.scrollIntoView({ block: 'nearest' });
      el?.animate([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 2px transparent' }], { duration: 1500, easing: 'ease-in' });
      useUI.setState({ revealAsset: null });
    }, 30);
    return () => clearTimeout(t);
  }, [reveal]);
  const all = Object.values(assets);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const list = all.filter((a) => words.every((w) => a.name.toLowerCase().includes(w)));
  const custom = useTemplates((s) => s.templates);

  return (
    <Panel id="bin" className="media-bin">
      <div className="panel-title tabs">
        <button className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Medien</button>
        <button className={tab === 'graphics' ? 'on' : ''} onClick={() => setTab('graphics')}>Grafiken &amp; Effekte</button>
      </div>
      <div className="panel-body">
        {tab === 'media' ? (
          <>
            <button className="btn wide" title="Strg+I" onClick={() => void pickAndImport()}>
              <Icon name="upload" size={14} /> Medien importieren
            </button>
            {(all.length > 5 || findMedia > 0) && (
              <input
                ref={findRef} className="bin-find" type="search" placeholder="Medien suchen …" title="Umschalt+F" value={find}
                onChange={(e) => setFind(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' && e.key !== 'Enter') return;
                  if (e.key === 'Escape') setFind('');
                  e.currentTarget.blur();
                }}
              />
            )}
            {all.length > 0 && list.length === 0 && <p className="empty">Kein Medium passt zur Suche.</p>}
            {all.length === 0 ? (
              <p className="empty">Dateien hierher oder irgendwo ins Fenster ziehen.<br />Video, Audio und Bilder (PNG, SVG, WebP mit Alphakanal).</p>
            ) : (
              list.map((a) => <AssetItem key={a.id} asset={a} />)
            )}
          </>
        ) : (
          <>
            <div className="group-title">Text</div>
            <div className="asset gen" {...dragProps({ type: 'text' })} onDoubleClick={() => appendAtPlayhead({ type: 'text' })}>
              <div className="thumb gen-thumb"><Icon name="type" size={20} /></div>
              <div className="info"><div className="name">Text-Einblender</div><div className="sub">Titel, Hinweise, Bauchbinden ohne Fläche</div></div>
              <button className="icon-btn" onClick={() => appendAtPlayhead({ type: 'text' })} title="Am Playhead einfügen"><Icon name="plus" size={14} /></button>
            </div>
            <div className="group-title">Effekte</div>
            <div className="asset gen" {...dragProps({ type: 'adjustment' })} onDoubleClick={() => appendAtPlayhead({ type: 'adjustment' })}>
              <div className="thumb gen-thumb"><Icon name="sliders" size={20} /></div>
              <div className="info"><div className="name">Einstellungsebene</div><div className="sub">Farbe &amp; Effekte für alles darunter</div></div>
              <button className="icon-btn" onClick={() => appendAtPlayhead({ type: 'adjustment' })} title="Am Playhead einfügen"><Icon name="plus" size={14} /></button>
            </div>
            <div className="group-title">Übergänge</div>
            <div className="tr-tiles">{CUT_TRANSITIONS.map((k) => <TransitionTile key={k} kind={k} />)}</div>
            <p>Auf einen Schnitt ziehen, oder Schnitt wählen und anklicken.</p>
            <div className="group-title">Untertitel</div>
            <div className="asset gen" onDoubleClick={() => addCaptionAtPlayhead()}>
              <div className="thumb gen-thumb"><Icon name="type" size={20} /></div>
              <div className="info"><div className="name">Untertitel</div><div className="sub">Eigene Spur, SRT und WebVTT</div><CaptionIO /></div>
              <button className="icon-btn" onClick={() => addCaptionAtPlayhead()} title="Untertitel am Playhead anlegen"><Icon name="plus" size={14} /></button>
            </div>
            <div className="group-title">Lower Thirds & Callouts</div>
            {(Object.keys(LOWER_THIRD_PRESETS) as LowerThirdTemplateId[]).map((id) => {
              const payload: DragPayload = { type: 'lowerThird', template: id };
              return (
                <div key={id} className="asset gen" {...dragProps(payload)} onDoubleClick={() => appendAtPlayhead(payload)}>
                  <div className="thumb gen-thumb"><Icon name="type" size={20} /></div>
                  <div className="info"><div className="name">{LOWER_THIRD_PRESETS[id].label}</div><div className="sub">{LOWER_THIRD_PRESETS[id].description}</div></div>
                  <button className="icon-btn" onClick={() => appendAtPlayhead(payload)} title="Am Playhead einfügen"><Icon name="plus" size={14} /></button>
                </div>
              );
            })}
            {custom.length > 0 && <div className="group-title">Eigene Vorlagen</div>}
            {custom.map((t) => {
              const payload: DragPayload = { type: 'lowerThird', template: t.style.template, style: t.style };
              return (
                <div key={t.id} className="asset gen" {...dragProps(payload)} onDoubleClick={() => appendAtPlayhead(payload)}>
                  <div className="thumb gen-thumb" style={{ borderLeft: `4px solid ${t.style.accent}` }}><Icon name="type" size={20} /></div>
                  <div className="info"><div className="name">{t.name}</div><div className="sub">Eigene Vorlage ({LOWER_THIRD_PRESETS[t.style.template].label})</div></div>
                  <button className="icon-btn" onClick={() => appendAtPlayhead(payload)} title="Am Playhead einfügen"><Icon name="plus" size={14} /></button>
                </div>
              );
            })}
          </>
        )}
      </div>
    </Panel>
  );
}
