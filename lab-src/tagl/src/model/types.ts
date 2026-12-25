/**
 * Timeline- & Clip-Datenmodell.
 *
 * Alle Zeitwerte der Timeline sind GANZZAHLIGE FRAMES (bei Projekt-fps).
 * Das vermeidet Float-Drift und macht Schnitte frame-genau. Sekunden gibt es nur an
 * der Grenze zu Medienelementen (siehe engine/).
 *
 * Das gesamte Modell ist reines, JSON-serialisierbares Datenmaterial (keine Klassen,
 * keine Medien-Objekte). Laufzeitobjekte (File, HTMLVideoElement, Peaks) leben in engine/.
 */

export type TrackKind = 'video' | 'audio' | 'graphic' | 'caption';
export type ClipKind = 'video' | 'audio' | 'image' | 'text' | 'lowerThird' | 'caption' | 'adjustment' | 'sequence';
export type AssetKind = 'video' | 'audio' | 'image';

export type AnimProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity';
export const ANIM_PROPS: AnimProp[] = ['x', 'y', 'scale', 'rotation', 'opacity'];
export type Ease = 'linear' | 'hold' | 'easeInOut';

/** t = Frames relativ zum Clip-Anfang */
/**
 * Übergänge an Clip-Rändern (Dauer in ganzzahligen Frames).
 *  - fade:       Clip blendet an seinem eigenen Rand ein/aus (Video: Deckkraft, Audio: Pegel)
 *  - dissolve:   Cross-Dissolve/Crossfade zwischen zwei direkt aneinanderliegenden Clips derselben Spur,
 *                zentriert auf den Schnitt (Details: model/transitions.ts)
 *  - dipToBlack: Ausblenden nach Schwarz und Einblenden aus Schwarz am Schnitt
 *  - wipeLeft, wipeRight, zoom, blurDissolve: wie dissolve um den Schnitt, das Bild zeichnet WebGL
 */
export type TransitionKind = 'fade' | 'dissolve' | 'dipToBlack' | 'wipeLeft' | 'wipeRight' | 'zoom' | 'blurDissolve';
export interface Transition {
  kind: TransitionKind;
  duration: number;
}

/** Interpolation zwischen diesem und dem nächsten Keyframe. Fehlt sie, gilt das ältere `ease` (linear/hold/easeInOut). */
export type Interpolation = 'linear' | 'hold' | 'bezier';
/** CSS-`cubic-bezier`-Kontrollpunkte [x1, y1, x2, y2]; x in [0,1], y darf überschwingen */
export type BezierPoints = [number, number, number, number];

export interface Keyframe {
  t: number;
  v: number;
  /** Ältere Easing-Angabe; bleibt für alte Dateien gültig. Neue Kurven setzen `interpolation`. */
  ease: Ease;
  interpolation?: Interpolation;
  bezier?: BezierPoints;
  /** Nur Pegelautomation: vom Ducking gesetzt (model/ducking.ts). `low` = abgesenkt, `was` = der Keyframe, der hier vorher stand */
  duck?: { low: boolean; was?: Pick<Keyframe, 'v' | 'ease' | 'interpolation' | 'bezier'> };
}
/** Animierbar sind die Transform-Werte und der Clip-Pegel (`gain`, linear) */
export type KeyProp = AnimProp | 'gain';
export const KEY_PROPS: KeyProp[] = [...ANIM_PROPS, 'gain'];
export type KeyframeMap = Partial<Record<KeyProp, Keyframe[]>>;

export interface Transform {
  /** Versatz zur Standardposition in Projekt-Pixeln */
  x: number;
  y: number;
  /** 1 = 100 % */
  scale: number;
  /** Grad, im Uhrzeigersinn */
  rotation: number;
  /** 0..1 */
  opacity: number;
}

export interface TextContent {
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  bold: boolean;
  align: 'left' | 'center' | 'right';
  /** Hex-Farbe oder null (kein Hintergrund) */
  background: string | null;
  bgOpacity: number;
  padding: number;
}

export type LowerThirdTemplateId = 'bar' | 'minimal' | 'box' | 'callout';

/** Ein-/Ausblend-Animation (die Ausblendung läuft rückwärts mit demselben Stil) */
export type LowerThirdAnim = 'none' | 'fade' | 'slideLeft' | 'slideUp' | 'wipe' | 'pop';
export type LowerThirdAlign = 'left' | 'center' | 'right';

/**
 * Einblender = Inhalt (title, subtitle, tag) + Stil + Animation. Alte Projektdateien enthalten nur einen Teil der
 * Felder; `normalizeLowerThird` (model/lowerThird.ts) ergänzt den Rest je nach Vorlage.
 */
export interface LowerThirdContent {
  template: LowerThirdTemplateId;
  /* Inhalt */
  title: string;
  subtitle: string;
  /** optionales Label/Tag über der Hauptzeile (leer = keins) */
  tag: string;
  /* Stil */
  accent: string;
  textColor: string;
  subColor: string;
  tagColor: string;
  bgColor: string;
  bgOpacity: number;
  fontFamily: string;
  titleSize: number;
  /** CSS-Schriftgewicht 100…900 (Hauptzeile) */
  fontWeight: number;
  /** Zeilenhöhe als Faktor der Schriftgrösse */
  lineHeight: number;
  /** Innenabstand in px */
  padding: number;
  /** Eckenradius in px */
  radius: number;
  align: LowerThirdAlign;
  /* Animation */
  anim: LowerThirdAnim;
  /** Dauer der Einblend-/Ausblend-Animation in Frames */
  animIn: number;
  animOut: number;
}

/** Alles ausser den Texten – das, was eine Vorlage speichert. */
export type LowerThirdStyle = Omit<LowerThirdContent, 'title' | 'subtitle' | 'tag'>;

export interface CustomLowerThirdTemplate {
  id: string;
  name: string;
  style: LowerThirdStyle;
}

/** Mischmodus einer Ebene gegen alles darunter (fehlend = normal). */
export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'add' | 'difference';

/**
 * Farbkorrektur und Effekte eines Clips. Alle Felder optional; fehlend = neutral (siehe model/color.ts).
 * Bereiche: exposure −4…4 (Blenden), contrast/saturation/temperature/tint −1…1, lutIntensity 0…1,
 * blur 0…1 (Anteil von 1/20 der Bildhöhe), vignette 0…1, sharpen 0…1.
 */
export interface ClipFx {
  exposure?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  /** Verweis auf Project.luts */
  lutId?: string;
  lutIntensity?: number;
  blur?: number;
  vignette?: number;
  sharpen?: number;
}

/** Eingebettete 3D-LUT: RGB je 8 Bit, Reihenfolge wie .cube (R am schnellsten), Base64. */
export interface LutAsset {
  id: string;
  name: string;
  /** Kantenlänge N (2…65); Daten = N³·3 Bytes */
  size: number;
  data: string;
}

interface ClipCommon {
  id: string;
  /** Gemeinsame Kennung verknüpfter Clips (Bild + Ton); fehlt = nicht verknüpft */
  link?: string;
  /** Gemeinsame Kennung gruppierter Clips (Strg+G): werden immer zusammen gewählt */
  group?: string;
  /** Deaktiviert (Umschalt+E): bleibt in der Timeline, ist aber weder zu sehen noch zu hören */
  disabled?: boolean;
  trackId: string;
  name: string;
  /** Frames auf der Timeline */
  start: number;
  duration: number;
  /** Start in der Quelle in Frames des Projekts (nur video/audio/sequence relevant) */
  srcIn: number;
  /** Wiedergabetempo 0.1…10 (nur video/audio/sequence); fehlend = 1 */
  speed?: number;
  /** Rückwärtslauf (nur video/audio/sequence); fehlend = false */
  reverse?: boolean;
  /** Bei anderem Tempo die Tonhöhe halten (nur video/audio/sequence); fehlend = sie folgt dem Tempo */
  holdPitch?: boolean;
  fadeIn: number;
  fadeOut: number;
  /** Linearer Pegel. Audio-Clips: Lautstärke. Video-Clips: eingebetteter Ton (nur ältere Projekte; 0 = reiner Bildclip) */
  gain: number;
  /** Rolle des Tons (Essential Sound, model/sound.ts); fehlt = die Rolle der Spur */
  role?: AudioRole;
  transform: Transform;
  keyframes: KeyframeMap;
  /** Mischmodus; fehlend = 'normal' */
  blend?: BlendMode;
  /** Farbe & Effekte; fehlend = neutral */
  fx?: ClipFx;
  /** optional – fehlende Felder in älteren .nle.json bedeuten „kein Übergang“ */
  transitionIn?: Transition;
  transitionOut?: Transition;
}

export interface MediaClip extends ClipCommon {
  kind: 'video' | 'audio' | 'image';
  assetId: string;
}
export interface TextClip extends ClipCommon {
  kind: 'text';
  text: TextContent;
}
export interface LowerThirdClip extends ClipCommon {
  kind: 'lowerThird';
  lowerThird: LowerThirdContent;
}
/** Ein Untertitel-Cue als Clip auf einer Untertitel-Spur. Der Stil sitzt an der Spur (`Track.caption`); `style` überschreibt einzelne Werte nur für diesen Cue */
export interface CaptionClip extends ClipCommon {
  kind: 'caption';
  /**
   * `src`: aus dem Text dieses Mediums entstanden (Asset-ID); beim Neubilden werden genau diese ersetzt.
   * `words`: aus welchen seiner Wörter (erstes, Anzahl). Passt der Wortlaut nicht mehr dazu, wurde er von Hand geändert.
   */
  caption: { text: string; speaker?: string; style?: CaptionOverride; src?: string; words?: [first: number, count: number] };
}
/**
 * Einstellungsebene: kein eigenes Bild, wendet `fx` (und Mischmodus/Deckkraft) auf alles darunter an –
 * bei isolierten Gruppen nur auf deren Inhalt. Liegt auf Grafikspuren.
 */
export interface AdjustmentClip extends ClipCommon {
  kind: 'adjustment';
}
/**
 * Verschachtelte Sequenz: spielt eine andere Sequenz des Projekts ab wie ein Medium (model/nesting.ts). Bild und Ton sind wie bei
 * einem Video zwei verknüpfte Clips; `sound` = die Tonhälfte, sie liegt auf einer Audiospur. Zeiten zählen in Frames dieser Sequenz,
 * auch wenn die innere eine andere Bildrate hat.
 */
export interface SequenceClip extends ClipCommon {
  kind: 'sequence';
  sequenceId: string;
  sound?: true;
}
export type Clip = MediaClip | TextClip | LowerThirdClip | CaptionClip | AdjustmentClip | SequenceClip;

/**
 * Spurgruppe. Die Spuren einer Gruppe liegen (samt Untergruppen) nebeneinander in `Project.tracks`. Ist sie `isolated`, wird ihr
 * Inhalt zuerst in einen eigenen transparenten Puffer gerendert (Mischmodi/Einstellungsebenen darin wirken nur
 * auf die Gruppe) und danach mit `blend`/`opacity` über das Bild darunter gelegt.
 */
export interface TrackGroup {
  id: string;
  name: string;
  isolated: boolean;
  blend?: BlendMode;
  /** 0…1; fehlt = 1 */
  opacity?: number;
  /** Gruppe, in der diese liegt (model/groups.ts); fehlt = in keiner */
  parentGroupId?: string;
}

import type { CaptionOverride, CaptionStyle } from './captions';
import type { Transcript } from './transcript';
import type { HandoffInfo } from './handoff';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  /** Audio-Spur: stumm. Video-/Grafik-Spur: ausgeblendet (inkl. Ton von Video-Clips) */
  muted: boolean;
  locked: boolean;
  /** nur Audio-Spuren */
  solo: boolean;
  /** Spur-Gain (linear, 0..2 = -∞..+6 dB); wirkt auf Audio- und Video-Spuren (Ton der Clips) */
  gain: number;
  /**
   * Pegelautomation: Keyframes über Clipgrenzen hinweg, `t` = Frame der Sequenz, `v` = Spur-Gain (linear, 0..2).
   * Sind welche gesetzt, gelten sie anstelle von `gain`; fehlt = keine Automation (model/automation.ts)
   */
  gainKeyframes?: Keyframe[];
  /** Rolle aller Clips dieser Spur, die keine eigene haben; fehlt = keine */
  role?: AudioRole;
  /** Stereo-Position -1 (links) … +1 (rechts); fehlt in alten Dateien = 0 */
  pan: number;
  /** 3-Band-EQ in dB (je -12…+12); fehlt in alten Dateien = 0 */
  eq: TrackEq;
  /** Kompressor nach EQ, Pan und Automation; fehlt = neutral */
  compressor?: TrackCompressor;
  /** Aux-Sends: Pegel (linear, 0..2) des Abgriffs auf einen Bus, nach Regler, Mute und Solo; fehlt = keiner */
  sends?: Partial<Record<BusId, number>>;
  /** nur Untertitel-Spuren: Darstellung; fehlt = Standardstil */
  caption?: CaptionStyle;
  /** innerste Gruppe der Spur (Verweis auf Project.groups) */
  groupId?: string;
  /** Zielspur für Einfügen, Schnitt am Playhead, Heben/Extrahieren …; fehlt = Vorgabe (unterste Bildspur, alle Tonspuren) */
  target?: boolean;
  /** Sync-Sperre: Spur rückt bei Einfügen und Ripple mit; fehlt = an */
  syncLock?: boolean;
}

/** Was ein Ton im Mix ist (Essential Sound) */
export type AudioRole = 'dialogue' | 'music' | 'sfx' | 'ambience';

/** Ducking: Musik- und Effektspuren unter dem Dialog absenken (model/ducking.ts) */
export interface Ducking {
  /** ab diesem Pegel (K-bewertet, dB) gilt der Dialog als Sprache */
  threshold: number;
  /** Absenkung in dB (0…40) */
  reduction: number;
  /** So lange (s) dauert der Weg nach unten; unten ist er, wenn die Sprache beginnt */
  attack: number;
  /** So lange (s) dauert der Weg zurück nach dem letzten Wort */
  release: number;
}

export type MarkerColor = 'green' | 'red' | 'purple' | 'orange' | 'yellow' | 'white' | 'blue' | 'cyan';
/** Marke auf der Timeline (nicht an einen Clip gebunden) */
export interface Marker {
  id: string;
  frame: number;
  name: string;
  note?: string;
  color?: MarkerColor;
  /** Aus einer Übergabe: Medium und Kennung der Marke darin (model/handoff.ts) */
  src?: [asset: string, mark: string];
}

/** Kanal-Kompressor (model/compressor.ts); Einheiten wie beim DynamicsCompressorNode */
export interface TrackCompressor {
  /** Schwelle in dB (−60…0); bei 0 greift er nie ein */
  threshold: number;
  /** Verhältnis n:1 (1…20) */
  ratio: number;
  /** Ansprechzeit in Sekunden */
  attack: number;
  /** Rückstellzeit in Sekunden */
  release: number;
  /** Aufholverstärkung in dB (0…24) */
  makeup: number;
}

export type BusId = 'A' | 'B';
/** Aux-Bus: Summe der Sends, geht mit eigenem Pegel durch seine Effekte auf den Master */
export interface AuxBus {
  /** linear, 0..2 */
  gain: number;
  muted: boolean;
  /** Effekte nach Pegel und Mute; fehlt = keine */
  fx?: BusFx;
}
/** Bus-Effekte (model/busFx.ts): EQ → Echo → Hall */
export interface BusFx extends TrackEq {
  /** Abstand der Wiederholungen in Sekunden */
  echoTime: number;
  /** Pegel jeder Wiederholung gegenüber der vorigen (linear) */
  echoFeedback: number;
  /** 0 = nur das Original … 1 = nur das Echo */
  echoMix: number;
  /** Nachhallzeit in Sekunden (bis −60 dB) */
  reverbTime: number;
  /** bis zu dieser Frequenz (Hz) klingt der Hall mit; tiefer = dumpfer */
  reverbTone: number;
  /** 0 = nur das Original … 1 = nur der Hall */
  reverbMix: number;
}

export interface TrackEq {
  lowGainDb: number;
  midGainDb: number;
  highGainDb: number;
}

export interface Asset {
  id: string;
  /** Hat das Video eine Tonspur? fehlt = unbekannt (gilt als ja) */
  audio?: boolean;
  name: string;
  kind: AssetKind;
  size: number;
  lastModified: number;
  /** Sekunden (video/audio) */
  duration?: number;
  width?: number;
  height?: number;
  /** gemessene Bildrate (nur Video, falls lesbar) */
  fps?: number;
  /** Text zum Ton (aus Tun): Wörter mit Zeiten in Sekunden der Quelle */
  transcript?: Transcript;
  /** Kam ohne Datei aus Tun: Der Inhalt liegt im Browser (IndexedDB), nicht auf der Platte */
  kept?: boolean;
  /** Welcher O-Ton aus Tun das ist: So findet ihn eine erneute Übergabe wieder (model/handoff.ts) */
  handoff?: HandoffInfo;
}

/** 'srgb' = auf den kodierten Werten wie bisher, 'linear' = mit Licht (Linear-Light); Näheres in model/color.ts */
export type ColorSpace = 'srgb' | 'linear';

/**
 * Was eine Sequenz ausmacht: Format, Spuren mit Clips und Automation, Gruppen, Marken, Mixer. Bei der offenen Sequenz steht das direkt
 * im Projekt, bei den übrigen in `Sequence.content` (model/tabs.ts).
 */
export interface SequenceContent {
  width: number;
  height: number;
  fps: number;
  /** Worin Ebenen gemischt werden; fehlt = 'srgb'. 'linear' braucht WebGL2 */
  colorSpace?: ColorSpace;
  /** Reihenfolge = Darstellung von OBEN nach UNTEN; oben = liegt im Bild oben drauf */
  tracks: Track[];
  clips: Record<string, Clip>;
  /** Master-Kanal des Mixers; fehlt in alten Dateien = Pegel 1 (0 dB) */
  master?: { gain: number };
  /** Aux-Busse, nur soweit verstellt; fehlt = 0 dB, nicht stumm */
  buses?: Partial<Record<BusId, AuxBus>>;
  /** Werte des Duckings, nur soweit verstellt; fehlt = Standard */
  ducking?: Ducking;
  /** Spurgruppen; fehlt = keine */
  groups?: Record<string, TrackGroup>;
  /** Marken, nach Frame sortiert; fehlt = keine */
  markers?: Marker[];
  /** Sequenz-In (inklusiv) und -Out (exklusiv) in Frames; fehlt = nicht gesetzt */
  inPoint?: number;
  outPoint?: number;
}
/** Eintrag eines Tabs */
export interface Sequence {
  id: string;
  name: string;
  /** Tab geschlossen; die Sequenz bleibt im Projekt */
  closed?: boolean;
  /** Inhalt, solange die Sequenz nicht offen ist */
  content?: SequenceContent;
}

/** Die Felder von `SequenceContent` gehören immer zur offenen Sequenz: Schnitt, Wiedergabe und Export kennen nur sie. */
export interface Project extends SequenceContent {
  version: 1;
  /** Kennung des Projekts; ältere Dateien erhalten beim Laden eine */
  id?: string;
  name: string;
  /** Medien und LUTs gelten für alle Sequenzen */
  assets: Record<string, Asset>;
  /** Eingebettete 3D-LUTs; fehlend = keine */
  luts?: Record<string, LutAsset>;
  /** Alle Sequenzen in der Reihenfolge der Tabs, die offene ohne `content`; fehlt = nur eine */
  sequences?: Sequence[];
  activeSequenceId?: string;
}
