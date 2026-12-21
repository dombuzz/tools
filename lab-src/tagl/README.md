# NLE Web – browserbasierter Mehrspur-Videoschnitt

React 18/19 · TypeScript · Zustand · Immer · Canvas 2D · WebAudio · Vite · Vitest

```bash
npm install
npm run dev            # Entwicklung
npm run typecheck && npm test && npm run build
npm run build:single   # dist/index.html als einzelne, eigenständige Datei
```

## Architektur

Drei strikt getrennte Schichten. Pfeile = erlaubte Abhängigkeiten.

```
 UI (React)  ──►  store/ (Zustand+Immer, Actions)  ──►  model/ (reine Daten + reine Funktionen)
     │                       │                                  ▲
     └──────────────►  engine/ (Auswertung, Compositor, Playback, Medienpool) ┘
                             └─► export/ (Backends, nur über Engine + Modell)
```

| Ordner | Inhalt |
|---|---|
| `src/model/` | `types.ts` Datenmodell · `ops.ts` Split/Trim/Move/Ripple/Crossfade/Spuren/`setTransition` · `transitions.ts` Übergangs-Regeln (Nachbarn, Obergrenzen, prune) · `keyframes.ts` · `snap.ts` · `timecode.ts` · `serialize.ts` (JSON) · `defaults.ts` (Vorlagen). Kein DOM, kein React. |
| `src/engine/` | `evaluate.ts` (Modell + Frame → Ebenen/Audioquellen, reine Funktion) · `compositor.ts` (Canvas-2D) · `playback.ts` (Uhr, Medien-Sync, Rendern) · `audio.ts` (WebAudio-Graph, Medienpool) · `mediaRegistry.ts` (File/Blob-URLs, Thumbnails) · `waveform.ts` |
| `src/graphics/` | Textblock und Lower-Third-/Callout-Vorlagen (Canvas-Zeichnung mit Ein-/Ausblend-Animation) |
| `src/store/` | `projectStore` (Projekt + Undo/Redo), `uiStore` (Auswahl, Werkzeug, Zoom), `transportStore` (Playhead, hochfrequent), `actions.ts` (Benutzerabsichten → Commits), `shortcuts.ts`, `persistence.ts` (Autosave) |
| `src/export/` | `ExportBackend`-Schnittstelle, `webcodecsExport.ts` (frame-genau, offline), `mediaRecorderExport.ts` (Fallback), `videoSources.ts` (Demuxer + VideoDecoder), `audioRender.ts` (OfflineAudioContext), `utils.ts` (Timestamps, Bitrate, Backpressure, Fallback) |
| `src/ui/` | Media-Bin, Preview (inkl. Direktverschieben im Bild), Inspector, Timeline, Dialoge |

### Datenmodell
* Alle Zeiten sind **ganzzahlige Frames** bei Projekt-fps (kein Float-Drift, frame-genaue Schnitte).
* `Project { assets, tracks[], clips{} }` – reines JSON. Spurreihenfolge = Darstellung oben → unten = Stapelreihenfolge im Bild.
* `Clip` = `MediaClip (video|audio|image)` | `TextClip` | `LowerThirdClip`, mit `start, duration, srcIn, fadeIn/Out, gain, transform, keyframes`.
* Spurtypen: **Video** (Video, Bild) · **Audio** · **Grafik** (Bild, Video-Overlay, Text, Lower Third/Callout). Spuren sind überlappungsfrei.
* Keyframes: pro Eigenschaft (`x, y, scale, rotation, opacity`) eine sortierte Liste `{t, v, ease}`; ohne Keyframes gilt der statische Wert.

### Undo/Redo
`commit(label, draft => …)` erzeugt per Immer ein neues Projekt; der Verlauf hält nur Referenzen (strukturelle Teilung). `coalesce`-Schlüssel fassen Slider-/Drag-Folgen zu einem Schritt zusammen.

### Rendering & Wiedergabe
`transport.frame` → `evaluateFrame(project, frame)` → `syncMedia()` (ein verstecktes `<video>` pro Clip, Audio über `MediaElementSource → Gain → Master`) → `renderFrame()` auf das Preview-Canvas. Master-Uhr = `performance.now()`; Videoelemente laufen frei und werden bei > 250 ms Drift nachgeführt. Beim Scrubben wird das letzte Bild gehalten, bis alle Videoframes dekodiert sind.

### Audio-Mixer
Pro Audio-/Videospur ein Kanalzug: `Clip-Gain (Fades, Equal-Power-Crossfade) → EQ (Lowshelf 120 Hz, Peaking 1 kHz, Highshelf 8 kHz, ±12 dB) → Pan → Spur-Gain (Mute/Solo) → Master-Bus (Master-Gain → Limiter −1 dBFS)`. Die Kette steckt in `engine/dsp.ts` und wird live (`engine/audio.ts`) und offline (`export/audioRender.ts`) identisch aufgebaut; Werte, Mute/Solo und Fader-Kennlinie liegen rein rechnerisch in `model/audioMix.ts`.

**Solo:** Sobald mindestens eine Spur mit Ton (Audio oder Video) Solo hat, sind nur Solo-Spuren hörbar (mehrere gleichzeitig möglich). Mute schlägt Solo. Grafik-Spuren zählen nicht.

**Metering:** Pro Spur und am Master zwei `AnalyserNode`s (L/R). Master wird vor dem Limiter gemessen, damit Übersteuerung sichtbar bleibt. Die Anzeige läuft über eine eigene rAF-Schleife direkt auf DOM-Refs (kein React-Rendering pro Frame), nur bei offenem Mixer. Clip-LED bleibt bis Klick/«Clip zurücksetzen» stehen.

Alte `.nle.json` ohne `pan`/`eq`/`master` laden mit neutralen Werten. Der Monitor-Regler in der Transportleiste wirkt nur auf die Lautsprecher, nicht auf den Export.

### Export
Rein über `ExportBackend`; der Dialog wählt WebCodecs (Standard) oder MediaRecorder, `runExport()` fällt automatisch auf MediaRecorder zurück, wenn WebCodecs oder ein passender Codec fehlt.

**WebCodecs-Pipeline** (`webcodecsExport.ts`): Offline-Schleife ohne rAF/Timer. Pro Frame: `evaluateFrame` → Videoquellen positionieren → `renderFrame` (Projektgrösse) → skaliert auf die Ausgabe → `VideoFrame(timestamp = round(n·1e6/fps), duration)` → `VideoEncoder` (Keyframe alle 2 s, Backpressure über `encodeQueueSize`) → Frame sofort `close()`. Audio: `OfflineAudioContext` (48 kHz, Stereo; Gain, Mute und Equal-Power-Crossfades aus `evaluateFrame`) → `AudioData`-Blöcke → `AudioEncoder`. Muxer: `mp4-muxer` (H.264 + AAC, sonst Opus in MP4) oder `webm-muxer` (VP9/VP8 + Opus), lazy geladen. Abbruch über `AbortController`; ein `finally` schliesst Encoder, offene Frames/Audiodaten und Videoquellen.

**Videoquellen** (`videoSources.ts`): bevorzugt mediabunny (Demuxer) + `VideoDecoder`, sequentiell – damit läuft der Export schneller als Echtzeit. Fällt auf ein verstecktes `<video>` mit Seek pro Frame zurück (~50 ms pro Frame), wenn Format/Codec nicht lesbar sind.

Abhängigkeiten: `mp4-muxer`, `webm-muxer` (MIT), `mediabunny` (MPL-2.0).

## Grenzen im Browser
* **Codecs:** Es geht nur, was der Browser dekodiert (H.264/AAC je nach Plattform, VP8/VP9/AV1, Opus). ProRes, MKV mit exotischen Codecs usw. werden beim Import abgelehnt – dafür Proxy-Transcodierung (ffmpeg.wasm/Server) vorsehen.
* **Speicher:** Wellenform nutzt `decodeAudioData` (ganze Datei im RAM, Limit 250 MB). Ein `<video>` pro Clip; sehr viele gleichzeitige 4K-Clips belasten Dekoder und RAM.
* **Frame-Genauigkeit:** `<video>.currentTime` ist beim Scrubben auf Frame-Mitte gezielt, aber nicht garantiert exakt (variable Frameraten). Der WebCodecs-Export schliesst diese Lücke (Decoder-Pfad: exakte Frames nach Zeitstempel).
* **MediaRecorder-Export** (nur Fallback) läuft in Echtzeit und braucht den Tab im Vordergrund; verpasste Frames sind bei hoher Last möglich.
* **Projektdatei** enthält keine Medien (nur Metadaten); Relink über Name + Grösse. Ausbau: `FileSystemFileHandle` in IndexedDB.
* Nur ganzzahlige fps (kein 29.97/Drop-Frame).

## Ausbau-Module (Einstiegspunkte)
| Modul | Wo ansetzen |
|---|---|
| Keyframe-Kurven-Editor | **erledigt** – siehe unten |
| Audio-Mixer | `AudioSource.gain` in `evaluate.ts`; Pegel/Pan/EQ/Meter in `engine/audio.ts` (`MediaPool`), Panel neu in `ui/` |
| Lower-Third-Editor | **erledigt** – siehe unten |
| Export im Worker | Render-Schleife in einen Worker verlagern (`renderFrame` ist canvas-unabhängig) |
| WebGL-Compositor | **erledigt** – siehe unten (offen: Linear-Light/Farbmanagement, Einstellungsebenen, GPU-Übergänge) |
| Geschwindigkeit/Rückwärts | **erledigt** – siehe unten |
| Spuren umsortieren | **erledigt** – siehe unten |

## Übergänge, Scrubbing, Shuttle (Schnittgefühl-Update)

- **Übergänge** (`model/transitions.ts`, `Clip.transitionIn/Out`, Dauer in Frames): `fade` (Clip-Rand), `dissolve`
  (Cross-Dissolve bzw. Audio-Crossfade, Equal-Power) und `dipToBlack` zwischen direkt aneinanderliegenden Clips derselben Spur.
  Der Schnitt liegt in der Mitte des Fensters; der Partner läuft über den Schnitt hinaus weiter (vorab bzw. nach dem Out-Punkt).
  Fehlt dort Quellmaterial, wird das erste/letzte Bild gehalten und der Ton bleibt stumm.
  Obergrenzen: Dissolve/Dip ≤ 2 × kürzester der beiden Clips, Fade ≤ Clip-Länge. `commit()` ruft `pruneTransitions` auf, das Übergänge
  nach Verschieben/Trimmen/Löschen/Teilen prüft und kürzt oder entfernt. Alte `.nle.json` ohne Übergangsfelder laden unverändert.
- **Auswertung**: `evaluate.ts` liefert im Überblendfenster zwei Ebenen derselben Spur (unten deckend, oben mit Fortschritt p) – der Compositor
  muss dafür nichts wissen. Ebenen von Partnern ausserhalb ihres Clips tragen `hold`.
- **Dip über Schwarz** wirkt über die Deckkraft; liegt auf tieferen Spuren Material, scheint es durch (kein eigener Schwarz-Layer).
- **Scrubbing** (`engine/playback.ts`): Seeks sind gebündelt – pro Element läuft höchstens ein Seek; bei `seeked` wird mit dem aktuellsten Ziel
  neu gerendert (Timeout 180 ms gegen hängende Seeks). Ton beim Scrubben stumm, optional kurze Schnipsel («Scrub-Ton»).
- **Tasten**: `←/→` 1 Frame, `Umschalt+←/→` 10 Frames · `J/K/L` Rückwärts/Pause/Vorwärts, mehrfach `L`/`J` = 1x → 2x → 4x
  (Rückwärts wird per Seek nachgeführt, ohne Ton; ab 4x ebenfalls stumm) · `Umschalt+Entf` Ripple-Löschen · `T` Standardübergang ·
  `F` Timeline folgt dem Playhead · `Umschalt+L` Schleife.

## Lower-Third-Editor mit eigenen Vorlagen

* Schema in `model/types.ts` (`LowerThirdContent`): Inhalt (Hauptzeile, Unterzeile, Label), Stil (Farben, Deckkraft, Schrift, Grösse, Gewicht, Zeilenhöhe, Innenabstand, Eckenradius, Ausrichtung) und Animation (`none|fade|slideLeft|slideUp|wipe|pop`, eigene Ein-/Aus-Dauer in Frames). `model/lowerThird.ts` ist rein: `normalizeLowerThird` (Defaults/Klemmung, ältere `.nle.json` laden unverändert), `lowerThirdProgress`/`lowerThirdAnimState` (Frame → Position/Deckkraft, Easing aus `model/keyframes.ts` über `applyEase`), `applyStyle` («Vorlage anwenden» behält die Texte) und Vorlagenliste (anlegen, umbenennen, duplizieren, löschen, (de)serialisieren).
* Eigene Vorlagen liegen in `localStorage` (`nle.lowerThirdTemplates.v1`, `store/templateStore.ts`), unabhängig vom Projekt. Sie erscheinen in der Media-Bin unter «Eigene Vorlagen» und lassen sich auf die Timeline ziehen.
* Inspector: `ui/LowerThirdPanel.tsx` mit den Reitern Inhalt / Stil / Animation / Vorlagen. Regler und Farbwähler fassen Änderungen per `coalesce` zusammen; «Vorlage anwenden» ist ein Undo-Schritt.

## Quellmonitor (Source Viewer)

* Reiter «Quelle» neben «Programm» über der Vorschau; Doppelklick auf ein Medium in der Media-Bin öffnet es dort.
* Zustand in `store/sourceViewerStore.ts` (aktives Medium, Frame, In/Out, Wiedergabe, Markierungen je Medium) – bewusst ausserhalb des `projectStore`, In/Out erzeugen keine Undo-Schritte. Erst das Übernehmen committet einen Schritt.
* `engine/sourcePlayer.ts`: eigenes `<video>`, gebündelte Seeks wie beim Scrubbing, J/K/L mit 1x/2x/4x (rückwärts per Seek); die Timeline-Wiedergabe stoppt den Quellmonitor und umgekehrt.
* Modell: `ops.addClipFromRange` (Out exklusiv; `clampSourceRange` klemmt auf die Mediendauer und erzwingt mindestens 1 Frame) mit `placement` frei / einfügen / überschreiben und `mode` V+A / Nur Video (Ton stumm) / Nur Audio. Aktion `sendRangeToTimeline` wählt die erste entsperrte passende Spur oder legt eine an und setzt den Playhead ans Clip-Ende.
* Kürzel (nur mit Fokus im Quellmonitor, `store/sourceActions.ts`): `I`/`O` setzen In/Out, `Alt+X` löscht, `J/K/L`, Leertaste, `←/→` (Umschalt: 10 Frames), Pos1/Ende, `,` einfügen, `.` überschreiben.
* Audio zeigt die Wellenform mit markiertem Bereich, Bilder eine Standbild-Vorschau.

## Tempo, Rückwärts, Spuren sortieren, automatisches Relink (Modul 6)

* **Zeitabbildung** (`model/clipTime.ts`, rein): `Clip.speed` (0.25–4, fehlend = 1) und `Clip.reverse` (fehlend = false), nur für Video/Audio. Der Clip deckt `[srcIn, srcIn + duration·speed]` der Quelle ab. `sourceFrame(c, local)` = `srcIn + local·speed`, rückwärts `srcIn + (duration−1−local)·speed` (bei Tempo 1 exakt gespiegelt); die Funktion ist linear und gilt darum auch für Überblend-Partner ausserhalb des Clips. `evaluateFrame`, Trim (`trimLimits`/`trimClip`: vorwärts wirkt die linke, rückwärts die rechte Kante auf `srcIn`) und Split nutzen sie; `parseProject` setzt fehlende Felder auf 1 / false.
* **Ops**: `setClipSpeed` behält den überstrichenen Quellbereich, die Länge folgt dem Tempo (begrenzt durch den nächsten Clip und das Medienende); `setClipReverse`; `moveTrack(trackId, targetIndex)` (Index 0 = vorderste Ebene).
* **Ton**: live läuft `playbackRate = Transportrate × Tempo` mit `preservesPitch = false` (Tonhöhe folgt dem Tempo, wie im Export); Rückwärts-Clips sind in der Vorschau stumm, werden im Export aber aus einem umgekehrten Puffer gerendert (`AudioSegment.rate/reverse`, `reverseBuffer`). Der Inspector weist darauf hin.
* **Export-Video** (`export/videoSources.ts`): Tempo ändert nur die Quellzeit je Frame, der sequenzielle Decoder kommt damit zurecht. Rückwärts verlangt Dekodieren ab dem Keyframe davor; ein Puffer von 12 Frames (`REVERSE_BANK_FRAMES`) macht das deutlich schneller (8 s, 720p, ein einziger Keyframe: 37 s → 8,7 s; vorwärts 3,3 s). Kosten bleiben stark vom GOP-Abstand abhängig.
* **UI**: Inspector «Geschwindigkeit» (0.5×/1×/2×, Slider mit `coalesce`, «Rückwärts»), Badge am Clip (`2×`, `↺`), gespiegelte Wellenform bei Rückwärts; Spurköpfe mit Pfeilen und Drag am Griff.
* **File-Handles** (`engine/fileHandles.ts`): Import über `showOpenFilePicker` bzw. Drop (`getAsFileSystemHandle`) legt das Handle in IndexedDB ab (Schlüssel = Asset-ID, nicht in der `.nle.json`). Beim Start und beim Öffnen eines Projekts verknüpft `autoRelink` fehlende Medien über `queryPermission`; beim Öffnen wird bei Bedarf `requestPermission` angefragt, sonst bietet der Relink-Dialog «Gemerkte Dateien öffnen». Name und Grösse müssen passen. Ohne API (Firefox, Safari) oder bei verschobenen Dateien bleibt der Dialog mit Name + Grösse.

## Keyframe-Kurven-Editor (Modul 2)

* **Modell** (`model/keyframes.ts`): `Keyframe.interpolation?: 'linear' | 'hold' | 'bezier'` und `bezier?: [x1, y1, x2, y2]` (CSS-`cubic-bezier`; x1/x2 auf 0…1 geklemmt, y darf überschwingen, −1…2). Die Kurve gilt für das Segment zwischen diesem und dem nächsten Keyframe. Ohne `interpolation` gilt das alte `ease` – ältere `.nle.json` laden unverändert (`normalizeKeyframes`).
* **Löser**: `cubicBezier(x1, y1, x2, y2, u)` mit Newton-Raphson (8 Schritte) und Bisektion als Rückfall; deterministisch, daher in Vorschau und Export identisch. Presets: Linear, Ease In, Ease Out, Ease In-Out, Sprung (Hold), Sanftes Überschwingen. `applyEase` nimmt weiter die alten Strings an (Lower-Third-Animationen).
* **Tempo/Rückwärts**: Keyframes liegen im lokalen Timeline-Raum des Clips, Tempo und Rückwärts verändern sie nicht (getestet).
* **UI**: pro animierbarer Eigenschaft Keyframe setzen/löschen, ‹ › zum vorigen/nächsten Keyframe und ∿ für den Kurveneditor (SVG, zwei Griffe mit Armen, Presets; ein Ziehen = ein Undo-Schritt).

## WebGL-Compositor mit Blend-Modi, LUTs und Effekten (Modul 7)

* **Aufbau**: `renderFrame(ctx, W, H, state, media)` hat dieselbe Signatur. `engine/backend.ts` wählt je Frame zwischen Canvas 2D und WebGL2 (`auto`: WebGL nur, wenn eine sichtbare Ebene einen Mischmodus ≠ normal oder wirksame Farbe/Effekte hat; `gl`/`2d` erzwingen). Das WebGL-Ergebnis (`engine/gl/glCompositor.ts`) wird per `drawImage` ins 2D-Ziel kopiert – so laufen Vorschau und WebCodecs-Export (Offscreen, Skalierung auf Ausgabegrösse, sofortiges `VideoFrame.close()`) über denselben Weg. Der Export hat einen eigenen GL-Kontext (`glScope 'export'`), der danach freigegeben wird.
* **Shader** (`engine/gl/shaders.ts`): vormultiplizierte Quelle → Weichzeichnen/Schärfen → Belichtung → Temperatur/Tönung → Kontrast → Sättigung → 3D-LUT (Stärke) → Vignette → Mischmodus (`normal, multiply, screen, overlay, darken, lighten, add, difference`, W3C-Formel mit Alpha). Text und Lower Thirds werden in Zielauflösung gerastert und pixelgenau platziert (scharf, richtiges Premultiplied-Alpha). Übergangsebenen (Dissolve, Über Schwarz) erben Mischmodus und Effekte ihres Clips.
* **Ressourcen**: Texturen nur bei neuem Bild/Inhalt hochgeladen, LRU-Cache (Raster ≤ 32, 240 Frames unbenutzt, 384 MB), `deleteTexture` + `loseContext()` beim Aufräumen.
* **Fallback**: kein WebGL2, Kontextverlust (`webglcontextlost`, nach `restored` wieder aufgebaut) oder GL-Fehler (nach 3 in Folge dauerhaft aus) → still Canvas 2D. Dort wirken Mischmodi (`globalCompositeOperation`) sowie Belichtung/Kontrast/Sättigung/Weichzeichnen (`ctx.filter`, Näherung); LUT, Temperatur, Tönung, Vignette und Schärfen entfallen. Der Inspector warnt, wenn WebGL2 fehlt.
* **Modell**: `Clip.blend?`, `Clip.fx?` (exposure ±4 Blenden, contrast/saturation/temperature/tint ±1, lutId/lutIntensity, blur/vignette/sharpen 0…1), `Project.luts?` (Base64 8 Bit). Gespeichert werden nur Abweichungen; alte Dateien laden neutral; ungültige Werte werden beim Laden bereinigt.
* **LUTs** (`model/cube.ts`): `.cube`-Import (`LUT_3D_SIZE` 2…65, `TITLE`, `DOMAIN_MIN/MAX`, Werte auf 0…1 geklemmt, keine 1D-LUTs, Fehlermeldung im Inspector).
* **Grenzen**: Rechnung im sRGB-kodierten Raum (kein Linear-Light, kein Farbmanagement/HDR); Videofarbumwandlung liegt beim Browser; 8-Bit-LUT-Ablage (65³ ≈ 1,1 MB Base64 im Projekt); Weichzeichner einstufig (Radius bis 5 % der Bildhöhe); Mischmodi wirken gegen das gesamte darunterliegende Bild; ein WebGL-Kontext pro Vorschau/Export (GPU kann bei Tab-Wechsel den Kontext entziehen → vorübergehend Canvas 2D).

## Codec-Lücke beim Export (MP4/Audio)
- `export/codecInfo.ts` (rein): `pickAudioCodec` (MP4: AAC → Opus; WebM: Opus), `exportHint`, `describeCodecs`, `probeAudioSupport` (`AudioEncoder.isConfigSupported` für `mp4a.40.2` und `opus`).
- Export-Dialog prüft beim Öffnen und vor dem Export; bei MP4 + Opus erscheint ein Hinweis mit Knopf «Auf WebM (VP9/Opus) umstellen». `ExportResult.codecs` nennt die tatsächlich geschriebenen Codecs (Anzeige «Geschrieben: MP4 · H.264 + Opus»).

## Untertitel (Captions)
- Spurtyp und Clip-Typ `caption` (ein Cue = ein Clip, Text/Sprecher in `clip.caption`), Stil pro Spur (`Track.caption`: Schrift, Grösse, Position unten/Mitte/oben, Hintergrundbox + Deckkraft, Abstand, Sprecher anzeigen). Alte `.nle.json` laden unverändert.
- `model/captions.ts` (rein): `parseSrt`/`parseVtt`/`exportSrt`/`exportVtt`, ms↔Frames (Ende exklusiv), BOM, CRLF, mehrzeilig, VTT `NOTE/STYLE/REGION`, `<v Name>`. Überlappende Cues werden beim Import abgeschnitten. SRT enthält den Sprecher nicht, VTT als `<v>`.
- Darstellung: `evaluate.ts` macht aus aktiven Cues Text-Ebenen (scharf im WebGL- und 2D-Pfad). UI: Media-Bin/Topbar «Untertitel importieren/exportieren (.srt/.vtt)», Inspector mit Textfeld, Beginn/Ende, «Am Playhead teilen», «Neu am Playhead», Cue-Liste, Spurstil.

## Einstellungsebenen und isolierte Gruppen
- Clip-Typ `adjustment` (nur auf Grafikspuren) mit denselben `fx`/`blend`/Deckkraft wie andere Clips. Im WebGL-Compositor liest sie das bisherige Summenbild (Kopie des Zielpuffers), wendet die Farb-/Effekt-Pipeline an und schreibt mit Deckkraft/Mischmodus zurück. Clip-Grenzen, Fades und Dissolve-Übergänge wirken über die Deckkraft. Transform (ausser Deckkraft) wird ignoriert.
- Spurgruppen (`Project.groups`, `Track.groupId`, `model/groups.ts`): zusammenhängende Spuren; ist eine Gruppe `isolated`, wird sie zuerst in einen eigenen transparenten Framebuffer gerendert, Mischmodi und Einstellungsebenen darin wirken nur auf die Gruppe; danach wird das Ergebnis mit Gruppen-Mischmodus und -Deckkraft aufgelegt. Eine Ebene tief, keine verschachtelten Gruppen. UI: Gruppen-Auswahl im Spurkopf, Inspector «Spurgruppen» (ohne Auswahl).
- GL: Hauptziel ist jetzt ein RGBA8-Framebuffer (am Ende `blitFramebuffer` auf das Canvas), dazu `back` (Hintergrundkopie) und bei Bedarf ein Gruppenpuffer; `resize`, `dispose()` und `webglcontextlost` geben alle frei, nach `restored` werden sie neu angelegt; der Export (`glScope = 'export'`) nutzt denselben Weg.
- Canvas-2D-Fallback: Einstellungsebenen nur als Näherung (`ctx.filter`: Belichtung, Kontrast, Sättigung, Weichzeichnen + Mischmodus); Inspector warnt. Gruppen laufen über ein eigenes Canvas. `auto` wählt WebGL nur, wenn eine Einstellungsebene wirksam ist oder eine Gruppe Mischmodus/Deckkraft hat.

## Anregungen aus anderen Editoren (Master-Uhr, Befehle, Schnittarten, Austausch, Cache)
Nur Ideen übernommen (kein Fremdcode).
- **Audio als Master-Uhr** (`engine/clock.ts`, rein): Das Bild folgt `AudioContext.currentTime` (abzüglich `outputLatency`, max. 250 ms) statt `performance.now()`. Die Uhr rechnet mit Zuwächsen; fällt das Audio aus (Kontext suspendiert, > 0,3 s ohne Fortschritt) oder springt es, läuft die Systemuhr bis zum nächsten `rebase`. Ohne laufenden AudioContext Systemuhr. Diagnose: `__nlePlayback.clockSource()`.
- **Command-Register** (`store/commandCore.ts` rein, `store/commands.ts`): jede Aktion hat ID, Parameter-Schema (Typ, Bereich, erlaubte Werte; unbekannte Felder werden abgelehnt) und optional Kürzel/Alias. Tastatur (`shortcuts.ts`), Tests und `globalThis.__nleCommands.list()/exec(id, params)` laufen über denselben Weg; `exec` liefert JSON (`ok`, `code`: unknown/invalid/disabled/error). Kürzel sind für die Schweizer Tastatur gewählt (keine AltGr-Zeichen).
- **Roll, Slip, Slide, Drei-Punkt** (`model/trimEdits.ts`, rein; Tests `trimEdits.test.ts`): Werkzeuge R/Y/U in der Timeline (Roll: an der Clip-Kante ziehen; Slip/Slide: im Clip ziehen), Vorschau per Simulation auf einer Kopie des Projekts (zeigt exakt das Ergebnis), ein Undo-Schritt. Tastatur: Strg+←/→ Roll, Strg+Umschalt+←/→ Slip, Alt+Umschalt+←/→ Slide. Alles klemmt auf Nachbarn, Quellreserve (inkl. Tempo/Rückwärts) und Mindestlänge 1 Frame. Drei-Punkt aus dem Quellmonitor: Playhead = Timeline-In (wie bisher), Strg+, = Playhead ist Timeline-Out, Strg+. = gewählten Clip durch den Quellausschnitt ersetzen (genau ein Quellpunkt). Bei vier gesetzten Punkten bestimmt der Quellbereich die Länge (kein automatisches Anpassen des Tempos).
- **Austausch** (`model/interchange.ts`, rein): Export-Dialog «Schnittliste». EDL (CMX3600, NON-DROP, eine Datei je Video-/Audio-Spur, Record ab 01:00:00:00, Reel-Namen ≤ 8 Zeichen, Tempo als M2, Dissolve als C+D-Ereignis) und OpenTimelineIO (`.otio`: Clips, Lücken, Transitions, LinearTimeWarp, relative Medienverweise). Nicht übertragen: Titel, Untertitel, Einstellungsebenen, Keyframes, Effekte, Pegel. Dissolve in der EDL ist eine Näherung (Überblendung beginnt am Schnitt, im Projekt liegt sie zentriert). Nicht gegen ein echtes Schnittprogramm geprüft.
- **Inhaltsbasierter Cache** (`engine/frameKey.ts`, `frameCache.ts`, rein): Der Schlüssel ist der kanonische Text aller bildbestimmenden Eigenschaften (ohne Frame-Nummer und Clip-IDs; Quellzeit nur bei Video), also ohne Kollisionsrisiko. Vorschau: im Stillstand/Scrubben gerenderte Frames werden als `ImageBitmap` gespeichert (LRU, 192 MB / 160 Frames) und beim erneuten Besuch sofort gezeigt; bei Wiedergabe ist der Cache aus. Er wird bei Relink und Schriftladen geleert (`__nleFrameCache.stats()/clear()`). Export: Ist der Inhalt gleich wie beim Frame davor (Standbild, ruhender Titel), entfallen Dekodieren und Compositing; der Encoder bekommt trotzdem einen Frame. Bei Videomaterial greift das nicht, weil sich die Quellzeit je Frame ändert.
- **Nicht umgesetzt (offen):** Linear-Light-Compositing, Crash-Journal in IndexedDB, Scopes (Waveform/Vektorskop).
