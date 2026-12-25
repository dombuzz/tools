# Tagl – Mehrspur-Videoschnitt im Browser

Bedienung, Kürzel und Schnittverhalten folgen Adobe Premiere Pro (siehe «Schnittverhalten wie in Premiere Pro»). Ausnahme: ↑ springt vorwärts, ↓ zurück, wie in Tun.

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
| `src/model/` | Reine Daten und Funktionen, kein DOM, kein React: `types.ts` · `sequence.ts` (Überschreiben, Einfügen, Heben/Extrahieren, Ripple, Rollen, Tempo, Ersetzen) · `tabs.ts` (mehrere Sequenzen) · `nesting.ts` (Sequenzen in Sequenzen), `clipKinds.ts` (was ist Ton, was läuft durch eine Quelle) · `links.ts` (Bild/Ton-Paare, Versatz) · `tracks.ts`, `markers.ts`, `level.ts` · `ops.ts` (Spuren, Clip-Eigenschaften, Übergänge setzen) · `trimEdits.ts` (Slip/Slide/Drei-Punkt) · `transitions.ts` · `keyframes.ts` · `clipTime.ts` · `captions.ts` · `automation.ts` (Pegelautomation der Spuren) · `audioMix.ts`, `compressor.ts`, `busFx.ts`, `loudness.ts` · `sound.ts`, `ducking.ts` (Essential Sound) · `interchange.ts` (EDL, OTIO), `cutList.ts` (Sequenzen dafür auflösen), `losses.ts` (was nicht mitkommt) · `serialize.ts`, `patch.ts` (Unterschied zweier Projekte) |
| `src/engine/` | `evaluate.ts` (Modell + Frame → Ebenen/Tonquellen) · `compositor.ts`, `gl/` · `playback.ts` (Uhr, Bild-Nachführung) · `videoUses.ts` (welche Videos braucht ein Bild) · `audioSources.ts`, `audioPlayer.ts`, `madeAudio.ts` (gerechneter Ton in Stücken) mit `nestedMix.ts` (innere Sequenzen) und `pitchHold.ts` (Tonhöhe halten), `timeStretch.ts`, `resample.ts`, `gainAutomation.ts` (Ton) · `dsp.ts`, `busFx.ts` (Mischgraph) · `audio.ts` (AudioContext, Medienpool) · `sourcePlayer.ts` (Quellmonitor) · `scopes.ts` (Waveform, Parade, Vektorskop) · `mediaRegistry.ts`, `waveform.ts` |
| `src/graphics/` | Textblock und Lower-Third-/Callout-Vorlagen |
| `src/store/` | `projectStore` (Projekt + Undo/Redo), `uiStore`, `transportStore`, `editing.ts` (alle Schnittbefehle auf Auswahl/Playhead/Quelle), `actions.ts` (Eigenschaften, Spuren, Import), `sound.ts` (Rollen, Angleichen, Ducking), `sequences.ts` (Tabs), `commands.ts` + `keys.ts` + `shortcuts.ts` (Befehlsregister, Tastatur), `programWindow.ts` (Programm in eigenem Fenster), `handoff.ts` (O-Töne aus Tun), `persistence.ts` (Autosave), `crashJournal.ts` + `journalDb.ts` (Crash-Journal) |
| `src/export/` | `ExportBackend`-Schnittstelle, `webcodecsExport.ts` (frame-genau, offline), `mediaRecorderExport.ts` (Ausweichweg), `videoSources.ts`, `audioRender.ts`, `utils.ts` |
| `src/ui/` | Media-Bin, Quell- und Programmmonitor, Inspector, Mixer, Dialoge · `ui/timeline/`: `Timeline.tsx` (Darstellung), `input.ts` (alle Mausgesten), `view.ts` (flüchtiger Zustand eines Zugs), `lines.ts` (Pegel-/Deckkraftlinie), `TrackLine.tsx` (Linie der Pegelautomation), `menus.ts` |

### Datenmodell
* Alle Zeiten sind **ganzzahlige Frames** bei Projekt-fps (kein Float-Drift, frame-genaue Schnitte).
* `Project { assets, tracks[], clips{} }` – reines JSON. Spurreihenfolge = Darstellung oben → unten = Stapelreihenfolge im Bild.
* `Clip` = `MediaClip (video|audio|image)` | `SequenceClip` | `TextClip` | `LowerThirdClip` …, mit `start, duration, srcIn, fadeIn/Out, gain, transform, keyframes`.
* Spurtypen: **Video** (Video, Bild) · **Audio** · **Grafik** (Bild, Video-Overlay, Text, Lower Third/Callout). Spuren sind überlappungsfrei.
* Keyframes: pro Eigenschaft (`x, y, scale, rotation, opacity`) eine sortierte Liste `{t, v, ease}`; ohne Keyframes gilt der statische Wert.

### Mehrere Sequenzen (Tabs)
- **Bedienung:** Leiste über der Timeline (`ui/timeline/SequenceTabs.tsx`). Klick öffnet, «+» legt eine leere Sequenz im Format der offenen an, Doppelklick benennt um, Rechtsklick dupliziert, schliesst oder löscht, «▾» zeigt alle, auch geschlossene. × schliesst nur den Tab, die Sequenz bleibt im Projekt. Umschalt+3 nochmals gedrückt öffnet die nächste. Befehle: `tab.new`, `tab.duplicate`, `tab.next`, `tab.previous`, `tab.close`, `tab.delete`, `tab.open`, `tab.rename`, `tab.insert`.
- **Was zur Sequenz gehört:** Format, Bildrate und Farbraum (Linear-Light), Spuren mit Clips und Pegelautomation, Spurgruppen, Marken, In/Out, Mixer (Master, Busse, Ducking). Medien und LUTs gelten für das ganze Projekt; wer ein Medium entfernt, entfernt seine Clips in allen Sequenzen (mit Rückfrage).
- **Datenmodell** (`model/tabs.ts`): Der Inhalt der offenen Sequenz steht wie immer direkt im Projekt (`Project extends SequenceContent`), die übrigen ruhen in `Project.sequences[].content`. Beim Wechsel tauschen die beiden ihren Platz, kopiert wird nichts. Schnitt, `makeEvaluator`, Mixer, Wiedergabe und Export lesen nur den offenen Inhalt und können nichts aus einer anderen Sequenz erwischen.
- **Ältere Projekte** erhalten beim Laden eine Startsequenz («Sequenz 1»), am Inhalt ändert sich nichts. Umgekehrt öffnet eine ältere Fassung von Tagl neue Dateien mit der zuletzt offenen Sequenz.
- **Verlauf:** Undo/Redo gilt für das ganze Projekt und öffnet immer die Sequenz, in der sich etwas ändert. Wechseln und Schliessen sind keine Schritte. Playhead, Zoom und Rollposition merkt sich der Browser je Sequenz, solange die Seite offen ist.
- **Umschalten** (`PlaybackEngine.changeSequence`): Wiedergabe hält, Echo und Hall verstummen, das Bild wird schwarz, bis das neue da ist; Medienelemente, Kanalzüge und Pegelanzeigen der bisherigen Sequenz verschwinden. Der Bild-Cache bleibt: Sein Schlüssel ist der Inhalt eines Bildes, nicht seine Herkunft.
- **Autosave** sichert alle Sequenzen und welche offen ist. **Export**, Schnittliste, Untertitel und Lautheit gelten für die offene; bei mehreren steht ihr Name im Dialog und im Dateinamen.
- **Einfügen zwischen Bildraten:** Kopierte Clips werden umgerechnet (gleiche Dauer in Sekunden).

### Sequenzen in Sequenzen (Nested Clips)
Ein `SequenceClip` (`kind: 'sequence'`, `sequenceId`) zeigt eine andere Sequenz des Projekts, als wäre sie ein Medium: mit Ausschnitt, Tempo, Rückwärts, Übergängen, Transform, Mischmodus, Effekten und Pegel. Bild und Ton sind zwei verknüpfte Clips; die Tonhälfte trägt `sound: true` und liegt auf einer Audiospur. Gespeichert wird nur der Verweis, Änderungen in der inneren sind aussen sofort zu sehen und zu hören.
- **Bedienung:** Tab in die Timeline ziehen. Um die offene Sequenz in eine andere zu legen, beim Ziehen kurz auf deren Tab warten, er öffnet sich. Rechtsklick auf den Tab: «Am Playhead in die offene Sequenz einsetzen». Doppelklick auf den Clip öffnet den Tab (auch einen geschlossenen), F oder «Sequenz an dieser Stelle öffnen» führt zum selben Bild. Kopieren und Einfügen gehen auch von Sequenz zu Sequenz.
- **Schutz** (`model/nesting.ts`): Selbst- und Ringverweise (A → B → A) und mehr als vier Sequenzen ineinander (`MAX_SEQUENCE_DEPTH`) lehnt `nestProblem` ab. `insertClip` und `placeNew` fragen es immer, beim Ziehen steht der Grund am Zeiger. `cleanNested` entfernt beim Laden Clips, die ins Leere zeigen, einen Ring schliessen oder zu tief liegen. `resolveInner` (`evaluate.ts`) prüft nochmals: Auch ein von Hand kaputt gemachtes Projekt läuft nie endlos.
- **Tab löschen** fragt nach, wenn die Sequenz irgendwo als Clip liegt, und nimmt diese Clips mit (ein Undo-Schritt). **Umbenennen** benennt die Clips mit um, ausser sie tragen einen eigenen Namen. Wird die innere kürzer, bleibt der Clip so lang, wie er ist; dahinter ist er leer und stumm.
- **Bild:** `evaluateFrame` hängt an die Ebene die Auswertung der inneren Sequenz an ihrer eigenen Stelle (`VisualLayer.nested`; andere Bildrate: das Bild, das zu dieser Zeit gilt). Gezeichnet wird sie für sich, durchsichtig, in ihrer eigenen Grösse und ihrem eigenen Farbraum, mit ihren Gruppen, Einstellungsebenen und GPU-Übergängen; das Ergebnis liegt eingepasst wie ein Video in der äusseren. In WebGL hat jede Grösse mit Farbraum eine Fläche (`Stage`) mit eigenem Puffer-Vorrat, `drawNested` rechnet beim Auflegen zwischen Lichtmengen und sRGB um. Canvas 2D nimmt je Sequenz eine Leinwand.
- **Schlüssel** (`frameKey`): enthält den ganzen Bildinhalt der inneren. Eine sichtbare Änderung darin macht genau die Bilder ungültig, in denen sie zu sehen ist, auch mehrere Stufen tief.
- **Ton** (`engine/nestedMix.ts`): `NestedMix` rechnet die innere mit `renderAudioMix`, also so, wie ihr eigener Export klingt (Kanalzüge, Automation, Busse, Master, Limiter), in Stücken von 5 s mit Vorlauf. Wiedergabe und Export lesen dieselben Stücke. Jede Stufe schneidet ihre 12 ms Verzögerung weg, Bild und Ton bleiben auch vierfach verschachtelt auf das Sample beieinander. Neu gerechnet wird nur, wenn sich am Ton der inneren etwas ändert; die letzten fünf Fassungen bleiben für Undo und Redo, solange der Speicher (144 MB) reicht.
  - *Vorausrechnen:* Am stehenden Playhead entstehen die nächsten 12 s im Hintergrund, während der Wiedergabe immer das nächste Stück. Beim Start liegt so viel bereit, dass der Nachschub reicht (`prepare`, nach der gemessenen Rechenzeit). Wer den Ton der inneren ändert und aussen sofort abspielt, wartet auf einem langsamen Rechner 0,2 s, mit Kompressor, Echo und Hall bis 2,5 s (`CUE_WAIT_NESTED_MS`: höchstens 3 s, danach läuft das Bild ohne Ton an und dieser steigt synchron ein).
- **Videos in der inneren** (`engine/videoUses.ts`): Jedes hat ein eigenes Medienelement je Weg (`aussen/innen`); was in den nächsten 2 s auftaucht, wird vorgeladen (`lookAhead`).
- **Grenzen:** Untertitel der inneren gehören zu ihrem Bild und stehen nicht in der Untertitel-Datei der äusseren. Eine EDL kann keine Sequenz enthalten; sie löst sie in die Medien darin auf (siehe «Austausch»).

### Undo/Redo
`commit(label, draft => …)` erzeugt per Immer ein neues Projekt; der Verlauf hält nur Referenzen (strukturelle Teilung). `coalesce`-Schlüssel fassen Slider-/Drag-Folgen zu einem Schritt zusammen.

### Autosave und Crash-Journal
- **Autosave** (`store/persistence.ts`): das ganze Projekt in `localStorage`, bei vollem Speicher in IndexedDB; 1,5 s nach der letzten Änderung und beim Verlassen der Seite. Wer ohne Pause arbeitet, hat dort einen alten Stand. Zudem bringt Chrome `localStorage` nur gelegentlich auf die Platte: Endete der ganze Browser hart, fehlte im Test auch eine 40 s alte Sicherung (nach 75 s war sie da).
- **Journal** (`store/crashJournal.ts`, eigene Datenbank `tagl-journal`): schreibt nach jedem Schritt, auch nach Undo und Redo, was sich geändert hat, während eines Zugs einmal pro Sekunde. Ein Eintrag enthält Zeitpunkt, Kennung von Projekt und Sequenz, eine Zusammenfassung («Clip einfügen · +2 Clips»), eine Prüfsumme und die Änderung als Liste von Pfaden (`model/patch.ts`), meist rund 100 Zeichen. Der erste und danach jeder 40. Eintrag enthält das ganze Projekt.
- **Grenzen:** höchstens 200 Einträge und 16 Mio. Zeichen je offene Seite, 7 Tage haltbar. Wird es zu viel, fällt vorne ein ganzer Abschnitt (vollständiger Eintrag samt Änderungen) weg, der letzte bleibt immer.
- **Absturz erkennen:** Beim normalen Verlassen schreibt Tagl eine Marke von wenigen Zeichen in `localStorage`, sobald der Autosave sicher alles hat. Ein Journal ohne Marke, dessen Seite nicht mehr lebt (Web Lock), stammt von einem Absturz. Alle anderen löscht der nächste Start, sobald der geöffnete Stand im neuen Journal steht («Tagl geöffnet»).
- **Dialog** (`ui/RecoveryDialog.tsx`): erscheint nur, wenn das Journal mehr enthält als die Sicherung. Offen ist vorerst die Sicherung; «Stand übernehmen» lädt den neuesten oder einen früheren Schritt, Strg+Z führt zurück. «Journal verwerfen» löscht es. Dasselbe Projekt gleichzeitig in zwei Tabs: Angeboten wird nur, was neuer ist als die Sicherung.
- **Fehler:** Beschädigte Einträge zählen nicht, es gilt der letzte lückenlose Stand davor. Ist der Speicher voll, gibt das Journal frühere Abschnitte frei und versucht es genau einmal neu. Nach drei Fehlschlägen hintereinander gibt es bis zum nächsten Start auf, ohne Meldung; der Autosave arbeitet unabhängig davon weiter.

### Rendering & Wiedergabe
`transport.frame` → `evaluateFrame(project, frame)` → Bild-Elemente nachführen → `renderFrame()` auf das Vorschau-Canvas. Uhr ist der `AudioContext`.

**Ton** (`audioSources.ts`, `audioPlayer.ts`): Dateien werden stückweise dekodiert (mediabunny + WebCodecs) und samplegenau im AudioContext eingeplant, 1,2 s im Voraus; Pegel, Fades und Überblendungen laufen als Automation. An Schnitten entstehen keine Lücken, Bild und Ton hängen an derselben Uhr. Am stehenden Playhead wird der erste Ton vorgeladen, damit nichts verschluckt wird. Änderungen während der Wiedergabe planen nur das Betroffene neu. Kann der Browser einen Codec so nicht dekodieren, spielt ein Medienelement (`handles()` = false).

**Bild**: stumme `<video>`-Elemente laufen mit; kleine Abweichungen gleicht ihr Tempo aus, grosse ein Sprung. Elemente kommender Clips stehen vorher auf ihrer Position. Beim Scrubben wird das letzte Bild gehalten, bis alle Frames dekodiert sind.

**Vorschauauflösung**: Wiedergabe und Scrubben rechnen nur so viele Pixel, wie der Monitor zeigt (½ oder ¼ der Projektgrösse, `renderFrame(…, q)`); das stehende Bild und der Export haben immer die volle Auflösung.

### Audio-Mixer
Pro Audio-/Videospur ein Kanalzug: `Clip-Gain (Fades, Equal-Power-Crossfade) → EQ (Lowshelf 120 Hz, Peaking 1 kHz, Highshelf 8 kHz, ±12 dB) → Pan → Pegelautomation → Kompressor → Makeup → Spur-Gain (Mute/Solo) → Master-Bus (Master-Gain → Limiter −1 dBFS)`. Nach dem Spur-Gain greifen die Sends ab: `Send A/B → Aux-Bus (Pegel, Mute → EQ → Echo → Hall) → Master-Bus`. Die Kette baut die Klasse `MixGraph` in `engine/dsp.ts`; live (`engine/audio.ts`) und offline (`export/audioRender.ts`) läuft dieselbe. Werte, Mute/Solo und Fader-Kennlinie liegen rein rechnerisch in `model/audioMix.ts`.

**Solo:** Sobald mindestens eine Spur mit Ton (Audio oder Video) Solo hat, sind nur Solo-Spuren hörbar (mehrere gleichzeitig möglich). Mute schlägt Solo. Grafik-Spuren zählen nicht.

**Kompressor** (`Track.compressor`, fehlt = neutral; `model/compressor.ts`): `DynamicsCompressorNode` mit Threshold −60…0 dB, Ratio 1…20, Attack 1…200 ms, Release 20…1000 ms, Makeup 0…24 dB; das Knie ist fest 6 dB. Bei Threshold 0 oder Ratio 1 wird er umgangen, bestehende Projekte klingen deshalb Wert für Wert gleich. Eigenheiten des Knotens, die die Kette ausgleicht:
- *Eigene Anhebung:* Der Browser hebt das Signal je nach Schwelle und Verhältnis bis über 30 dB an. `autoMakeup` rechnet das nach (in Chrome 158 auf 0,001 dB bestätigt) und zieht es ab. Beim Drehen wechseln Schwelle und Ausgleich im selben Rechenblock, sonst hüpft der Pegel.
- *Vorlauf 6 ms:* Spuren ohne Kompressor laufen über eine gleich lange Verzögerung. Alle Wege zum Master sind gleich lang (kein Kammfilter mit Sends oder doppelten Spuren), und er lässt sich während der Wiedergabe ohne Knacks zuschalten. Die Bilduhr rechnet den Vorlauf der Kette (12 ms mit Limiter) ein.
- *Langsames Anlaufen:* Frisch angelegt öffnet er erst mit seiner Rückstellzeit. Er läuft darum mit anderen Zeiten an und ist erst danach zu hören; die Wiedergabe wartet darauf höchstens 0,25 s.
- *Reihenfolge:* Er liegt hinter der Automation und vor dem festen Regler. Eine Automationsfahrt trifft also auf den Kompressor und wirkt über der Schwelle schwächer als derselbe Zug am Regler (Testsignal, 3:1 bei −24 dB: −12 dB Automation → −6 dB). In Premiere liegen Spureffekte standardmässig vor Regler und Automation.

**Aux-Sends und Busse** (`Track.sends`, `Project.buses`; fehlt = keine Sends, Busse auf 0 dB): Jede Spur kann einen Anteil auf Bus A und B geben, abgegriffen nach Regler, Mute und Solo. Eine stumme oder von Solo ausgeschlossene Spur speist also auch keinen Bus. Ohne Effekte macht ein Send die Spur nur lauter (0 dB auf einen Bus = +6 dB).

**Bus-Effekte** (`Project.buses.A.fx`, fehlt = keine; Werte in `model/busFx.ts`, Schaltung in `engine/busFx.ts`): nach Pegel und Mute hintereinander 3-Band-EQ wie bei den Spuren → Echo (30 ms…1 s, Feedback 0…80 %, abwechselnd links und rechts) → Hall (0,3…5 s, Klang 1…10 kHz). Echo und Hall haben je einen «Mix» mit gleicher Leistung: 0 % = Original, 100 % = nur der Effekt.
- *Kein zusätzlicher Vorlauf:* Das Original läuft neben den Effekten durch, es bleibt bei den 12 ms der Kette. Ohne wirksame Effekte entsteht kein einziger Knoten, bestehende Projekte klingen Wert für Wert gleich. (Kommen am Master mehr als zwei Wege zusammen, addiert Chrome sie in wechselnder Reihenfolge; die letzte Stelle schwankt dann von Lauf zu Lauf, auch ohne Effekte. Gemessen: höchstens −118 dBFS.)
- *Echo ohne Rückführung:* eine Kette von Verzögerungen, bis die nächste Wiederholung unter −60 dB läge. Eine Schleife wäre in Chrome je Umlauf um einen Rechenblock länger, und der dauert bei Wiedergabe (44,1 kHz) und Export (48 kHz) nicht gleich lang.
- *Hall:* Faltung mit einer errechneten Impulsantwort, keine Datei. Sie ist in Sekunden festgelegt und wird erst dann abgetastet, klingt also bei jeder Abtastrate gleich.
- *Drehen während der Wiedergabe:* Zeit, Feedback und Klang bauen höchstens alle 150 ms einen neuen Weg auf, der alte klingt aus. Kein Knacken, keine Tonsprünge.
- *Nachklang:* Bus-Mute schliesst den Eingang, der Rest klingt aus. Halt und Sprung schneiden ihn ab, beim Rücksprung einer Schleife klingt er weiter. Ein Export von In bis Out rechnet so viel Vorlauf mit, wie Echo und Hall nachklingen (`planAudioMix`): Er tönt am Anfang gleich wie dieselbe Stelle im ganzen Export. Am Ende der Sequenz ist Schluss, auch mitten im Hall.

**Bedienung:** Kopfzeile «Kompressor» klappt die Regler aller Züge auf und zeigt, wie viele dB gerade weggenommen werden. Bus-Züge erscheinen, sobald ein Send offen oder der Bus verstellt ist; dort klappt «Effekte» EQ, Echo und Hall beider Busse auf. Doppelklick setzt einen Regler zurück, ↺ den ganzen Zug. Zeiten, Ratio und Hall-Klang laufen logarithmisch. Befehle: `track.compressor`, `track.send`, `bus.gain`, `bus.mute`, `bus.fx`, `bus.reset`.

**Pegelautomation** (`Track.gainKeyframes`, fehlt = keine): Keyframes in Frames der Sequenz, unabhängig von den Clips, mit denselben Kurven wie überall (`model/keyframes.ts`). Sind welche gesetzt, gelten sie anstelle des festen Spur-Pegels.
- *Timeline:* Der Knopf mit der Kurve im Spurkopf zeigt die Linie der Spur statt der Clip-Pegel. Ziehen ändert, Strg+Klick oder Zeichenstift setzt einen Keyframe, Doppelklick löscht, Rechtsklick wählt den Verlauf (Linear, Weich, Halten). Keyframes rasten an Schnitten, Marken und am Playhead ein.
- *Mixer und Spurkopf:* Der Regler folgt dem Playhead. Im Stillstand setzt er dort einen Keyframe; während der Wiedergabe schreibt er mit, solange man ihn hält (`ui/trackLevel.ts`, `writeRide`: ausgedünnt, ein Undo-Schritt, danach in 0,5 s zurück zum bisherigen Verlauf).
- *Gleicher Ton live und im Export:* `engine/gainAutomation.ts` erzeugt den Ablauf für beide (Wert je Frame-Mitte, dazwischen `linearRampToValueAtTime`), live stückweise im Voraus, offline am Stück; darauf misst auch die Lautheit. Er liegt auf einem eigenen Gain-Knoten, Mute und Solo bleiben davon unberührt.
- *Einfügen, Extrahieren, Ripple:* Die Automation der mitrückenden Spuren rückt mit wie die Marken (`rippleGainKeys`). In Premiere bleibt sie stehen.

**Essential Sound** (`model/sound.ts`, `model/ducking.ts`, Messungen in `export/soundRun.ts`, Bedienung unten im Mixer in `ui/SoundBox.tsx`):
- *Rollen* (`Track.role`, `Clip.role`: Dialog, Musik, SFX, Atmo; fehlt = keine): im Mixer je Spur, im Inspector je Clip. Ein Clip ohne eigene Rolle hat die seiner Spur.
- *Angleichen:* Jeder hörbare Clip mit Rolle wird für sich gemessen (EBU R128) und über seinen Clip-Pegel auf die Lautheit der Rolle gebracht: Dialog −23, Musik −25, SFX −21, Atmo −30 LUFS, höchstens +15 dB. Danach kommt der Master so zu liegen, dass der ganze Mix −23 LUFS hat. Stumme oder von Solo ausgeschlossene Spuren, gesperrte Spuren und Clips ohne Rolle bleiben, wie sie sind. Alles zusammen ist ein Undo-Schritt.
- *Ducking:* Misst den Dialog je Frame, so wie er auf den Master geht, und setzt in die Pegelautomation der Musik- und SFX-Spuren Keyframes, die sie darunter absenken (Threshold −60…−20 dB, Absenkung 0…40 dB, Attack, Release; `Project.ducking`, fehlt = Standard). Unten ist die Musik, wenn das erste Wort kommt; bleibt zwischen zwei Sätzen weniger als eine halbe Sekunde auf vollem Pegel, bleibt sie unten. Wiedergabe und Export lesen dieselbe Automation wie sonst, es gibt dafür keine zweite Schaltung.
- *Regler nachträglich drehen* ändert Werte und Keyframes im selben Undo-Schritt, ohne neu zu messen. Wurde der Dialog inzwischen geschnitten, zeigt der Mixer «Dialog geändert»; «Neu erzeugen» misst nach.
- *Eigene Automation bleibt:* Vom Ducking gesetzte Keyframes tragen `duck`, überschriebene eigene stecken in `duck.was`. «Entfernen» stellt die Linie genau wieder her. Was nachträglich in eine Absenkung gesetzt wurde, fällt mit ihr weg. Spuren, die selbst Dialog tragen, werden nicht abgesenkt.
- Befehle: `track.role`, `clip.role`, `sound.measure`, `sound.match`, `sound.duck`, `sound.unduck`, `sound.ducking`.

**Export-Anfang:** Limiter und Kompressoren des Browsers blenden nach dem Start kurz ein. `audioRender.ts` rechnet deshalb 0,5 s Stille vorweg und schneidet sie samt dem Vorlauf der Kette weg; live wird der AudioContext schon bei der ersten Bedienung angelegt.

**Metering:** Pro Spur, Bus und am Master zwei `AnalyserNode`s (L/R). Master wird vor dem Limiter gemessen, damit Übersteuerung sichtbar bleibt. Die Anzeige (`ui/Meters.tsx`) läuft über eine gemeinsame rAF-Schleife direkt auf DOM-Elementen (kein React-Rendering pro Frame) und ruht bei Stille. Clip-LED bleibt bis Klick/«Clip zurücksetzen» stehen.

Alte `.nle.json` ohne `pan`/`eq`/`master`/`compressor`/`sends`/`buses`/`role`/`ducking` laden mit neutralen Werten; gespeichert wird ab `compressor` nur, was verstellt ist. Der Monitor-Regler in der Transportleiste wirkt nur auf die Lautsprecher, nicht auf den Export.

### Export
Rein über `ExportBackend`; der Dialog wählt WebCodecs (Standard) oder MediaRecorder, `runExport()` fällt automatisch auf MediaRecorder zurück, wenn WebCodecs oder ein passender Codec fehlt.

**WebCodecs-Pipeline** (`webcodecsExport.ts`): Offline-Schleife ohne rAF/Timer. Pro Frame: `evaluateFrame` → Videoquellen positionieren → `renderFrame` (Projektgrösse) → skaliert auf die Ausgabe → `VideoFrame(timestamp = round(n·1e6/fps), duration)` → `VideoEncoder` (Keyframe alle 2 s, Backpressure über `encodeQueueSize`) → Frame sofort `close()`. Audio: `OfflineAudioContext` (48 kHz, Stereo; Gain, Mute und Equal-Power-Crossfades aus `evaluateFrame`) → `AudioData`-Blöcke → `AudioEncoder`. Muxer: `mp4-muxer` (H.264 + AAC, sonst Opus in MP4) oder `webm-muxer` (VP9/VP8 + Opus), lazy geladen. Abbruch über `AbortController`; ein `finally` schliesst Encoder, offene Frames/Audiodaten und Videoquellen.

**Videoquellen** (`videoSources.ts`): bevorzugt mediabunny (Demuxer) + `VideoDecoder`, sequentiell – damit läuft der Export schneller als Echtzeit. Fällt auf ein verstecktes `<video>` mit Seek pro Frame zurück (~50 ms pro Frame), wenn Format/Codec nicht lesbar sind.

Abhängigkeiten: `mp4-muxer`, `webm-muxer` (MIT), `mediabunny` (MPL-2.0).

## Grenzen im Browser
* **Codecs:** Es geht nur, was der Browser dekodiert (H.264/AAC je nach Plattform, VP8/VP9/AV1, Opus). ProRes, MKV mit exotischen Codecs usw. werden beim Import abgelehnt – dafür Proxy-Transcodierung (ffmpeg.wasm/Server) vorsehen.
* **Speicher:** Wellenformen grosser Dateien (> 60 MB) und der Ton grosser Dateien im Export (> 120 MB) werden stückweise gelesen. Höchstens 14 Medienelemente; mehrere 4K-Ebenen gleichzeitig belasten den Dekoder.
* **Frame-Genauigkeit:** `<video>.currentTime` ist beim Scrubben auf Frame-Mitte gezielt, aber nicht garantiert exakt (variable Frameraten). Der WebCodecs-Export schliesst diese Lücke (Decoder-Pfad: exakte Frames nach Zeitstempel).
* **MediaRecorder-Export** (nur Fallback) läuft in Echtzeit und braucht den Tab im Vordergrund; verpasste Frames sind bei hoher Last möglich.
* **Projektdatei** enthält keine Medien (nur Metadaten); Relink über Name + Grösse bzw. gemerkte Datei-Handles.
* Nur ganzzahlige fps (kein 29.97/Drop-Frame).

## Schnittverhalten wie in Premiere Pro

Kürzel sind die Windows-Standardbelegung von Premiere (`store/commands.ts`, vollständige Liste in der App: F1). Buchstaben gelten nach dem aufgedruckten Zeichen, Satzzeichen zusätzlich nach ihrer Lage auf der US-Tastatur: Heben (`;`) und Extrahieren (`'`) liegen damit auf Ö und Ä. Der Browser gibt Strg+N/T/W und Strg+Umschalt+N/T nicht her. Anders als in Premiere heisst ↑ vorwärts und ↓ zurück, gleich wie im Tonprogramm Tun: ohne Zusatztaste zum nächsten und vorigen Schnitt der Zielspuren, mit Umschalt auf allen Spuren, mit Strg zum nächsten und vorigen Clip, mit Strg+Alt zum Untertitel. Umdrehen lässt es sich an einer Stelle (`AHEAD` und `BACK` in `commands.ts`). Strg+← und Strg+→ trimmen wie in Premiere den gewählten Schnittpunkt; ist stattdessen ein Clip gewählt, schieben sie ihn um 1 Frame (mit Umschalt um 5), gleich wie in Tun.

**Maus in der Timeline** (`ui/timeline/input.ts`). Die Vorschau eines Zugs ist die echte Operation auf einer Kopie des Projekts (`useTlView.sim`), beim Loslassen wird dieselbe Funktion als ein Undo-Schritt angewandt.

| Geste | Wirkung |
|---|---|
| Clip ziehen | überschreibt am Ziel; Strg = einfügen, Strg schon beim Anfassen = Lücke am Ursprung schliessen, Strg+Alt = umordnen, Alt = Kopie, Umschalt = Zeit halten |
| Kante ziehen | trimmen; Strg = Ripple bzw. auf dem Schnitt Rollen; Alt = nur Bild oder nur Ton (J-/L-Schnitt) |
| Klick auf Kante / Lücke / Übergang | wählt sie; Strg+Pfeile, E, Strg+D, Entf wirken darauf |
| Medium/Quelle/Sequenz-Tab ablegen | Bild und Ton auf ihre Spuren, unter den Spuren entstehen neue; Strg = einfügen, Alt auf einem Clip = Inhalt ersetzen |
| Überblendung / Über Schwarz (Reiter «Grafiken & Effekte») | auf einen Schnitt ziehen; am freien Clip-Ende wird daraus eine Ein-/Ausblendung |
| Doppelklick auf Clip | Quellmonitor an derselben Stelle, In/Out = Ausschnitt des Clips; bei einer verschachtelten Sequenz deren Tab |
| Pegel-/Deckkraftlinie | ziehen; Strg+Klick oder Zeichenstift setzt Keyframes, Rechtsklick wählt den Verlauf. Deckkraft nur mit dem Zeichenstift, auf hohen Spuren oder wenn sie schon verändert ist |

**Regeln** (`model/sequence.ts`, geprüft mit einem Zufallstest über Bild/Ton-Paare):
- Spurkopf: Quell-Zuordnung (V1/A1 links), Zielspur, Sync-Sperre, Schloss, Stumm/Solo. Einfügen, Extrahieren und Ripple verschieben alle Spuren mit Sync-Sperre gemeinsam; ein Clip, der dabei durchtrennt würde, wird geteilt oder die Aktion mit Nennung der Spur abgelehnt. Ein verknüpftes Paar gerät dadurch nie unbemerkt auseinander; verschobene Paare tragen die Zahl der Frames.
- Quelle → Sequenz (`,` `.`): In/Out in Quelle und Sequenz als Drei- oder Vier-Punkt-Schnitt, sonst ab Playhead.
- Q/W, Umschalt+Q/W, Strg+K, Heben/Extrahieren, Match Frame (F) wirken auf die Zielspuren.
- Out ist intern exklusiv gespeichert, die Anzeige ist wie in Premiere (der Frame am Out gehört dazu).
- Clip-Pegel bis +15 dB, Tempo 10–1000 %, wahlweise mit gleicher Tonhöhe.
- Ziffern tippen + Enter springt zum Timecode (1205 = 12 s 5 Frames); `+`/`−` vom Ziffernblock versetzt den Playhead bzw. die gewählten Clips oder den gewählten Schnittpunkt. `[` `]` ändern den Clip-Pegel um 1 dB, `{` `}` um 6 dB.
- Programmmonitor: Zoomstufen, sichere Ränder, Vollbild (Strg+`, Strg+Ü), Maximieren (`` ` `` bzw. Ü), zusätzlich in einem eigenen Fenster (Strg+Umschalt+Ü, siehe unten). Summenpegel rechts neben der Timeline. Rechtsklick auf Rückgängig/Wiederholen zeigt den Verlauf.

**Nicht vorhanden**: Multikamera, Spurhöhe je einzelner Spur (nur Bild- und Tonspuren gemeinsam).

## Übergänge, Scrubbing, Shuttle (Schnittgefühl-Update)

- **Übergänge** (`model/transitions.ts`, `Clip.transitionIn/Out`, Dauer in Frames): `fade` (Clip-Rand), `dissolve`
  (Cross-Dissolve bzw. Audio-Crossfade, Equal-Power) und `dipToBlack` zwischen direkt aneinanderliegenden Clips derselben Spur.
  Der Schnitt liegt in der Mitte des Fensters; der Partner läuft über den Schnitt hinaus weiter (vorab bzw. nach dem Out-Punkt).
  Fehlt dort Quellmaterial, wird das erste/letzte Bild gehalten und der Ton bleibt stumm.
  Obergrenzen: am Schnitt ≤ 2 × kürzester der beiden Clips, Fade ≤ Clip-Länge. `commit()` ruft `pruneTransitions` auf, das Übergänge
  nach Verschieben/Trimmen/Löschen/Teilen prüft und kürzt oder entfernt. Alte `.nle.json` ohne Übergangsfelder laden unverändert.
- **Auswertung**: `evaluate.ts` liefert im Überblendfenster zwei Ebenen derselben Spur (unten deckend, oben mit Fortschritt p) – der Compositor
  muss dafür nichts wissen. Ebenen von Partnern ausserhalb ihres Clips tragen `hold`.
- **GPU-Übergänge**: `wipeLeft`, `wipeRight` (die Kante läuft nach links bzw. rechts), `zoom` (hinein ins alte Bild, aus dem neuen heraus, mit
  Bewegungsunschärfe) und `blurDissolve`. Fenster, Quellmaterial, Ton und Gültigkeit wie `dissolve` (`isOverlap`), nur das Bild wechselt anders.
  - *Verlauf*: `transitionLook(kind, t)` in `model/transitions.ts` macht aus dem Fortschritt 0…1 Mischung, Kante, Vergrösserung und Unschärfe. Der
    Shader bekommt genau diese Werte, die Kurven stehen also nur einmal da und sind ohne GPU getestet.
  - *Auswertung*: Die kommende Ebene trägt `transition: { kind, t }`, alle Ebenen der Spur dieselbe Nummer `run`. Die Deckkraft enthält `t` nicht.
    `frameKey` nimmt beides mit: jede Art und jeder Fortschritt hat einen eigenen Schlüssel.
  - *WebGL* (`glCompositor.ts`, `drawRun`): Beide Seiten entstehen je in einem eigenen Puffer, `FRAG_TRANSITION` macht daraus ein Bild, das wie
    eine Ebene auf dem Rest liegt, auch in Gruppen und mit Mischmodus. Überlappen sich zwei Übergänge um einen kurzen Clip, ist das
    Ergebnis des ersten die abgehende Seite des zweiten. Gilt in sRGB und Linear-Light.
  - *Rückfall auf die Überblendung* (`t` als Deckkraft): ohne WebGL2, solange der GPU-Kontext fehlt, mit Einstellungsebenen (kein eigenes
    Bild) und bei verschiedenen Mischmodi. Der Inspector sagt es.
  - *Weg*: Clips mit einem solchen Übergang laufen ganz über WebGL (`gpu`), denn verkleinerte Bilder sind dort etwas weicher als in Canvas 2D; der
    Wechsel fiele sonst mitten in die Einstellung. `prepareTransitions` übersetzt die Shader im Stillstand, damit der erste Übergang nicht stockt.
  - *Bedienung*: Kacheln unter «Grafiken & Effekte» auf den Schnitt ziehen oder anklicken, Inspector, Rechtsklick auf den Übergang, Befehle
    `seq.transition.…`. Auf Tonschnitten wird jeder zum Crossfade.
  - *Austausch*: ältere Fassungen von Tagl kennen die Arten nicht und zeigen dort einen harten Schnitt.
- **Dip über Schwarz** wirkt über die Deckkraft; liegt auf tieferen Spuren Material, scheint es durch (kein eigener Schwarz-Layer).
- **Scrubbing** (`engine/playback.ts`): pro Element läuft höchstens ein Sprung (Seek), und er wird abgewartet – ersetzte Sprünge kämen bei
  langsamen Dateien nie an. Bei `seeked` wird zuerst das angekommene Bild gezeichnet, dann geht es zum aktuellsten Ziel (`still`, `jumps`):
  Ab dem Sprung liefert das Element kein Bild mehr. Fehlt ein Bild, bleibt das bisherige stehen statt schwarz zu blitzen (`waitFor`, höchstens 4 s),
  auch am Schnitt während der Wiedergabe. Ton beim Scrubben stumm, optional kurze Schnipsel («Scrub-Ton»).
- **Shuttle**: `J/K/L`, mehrfach = 1× → 2× → 4×, `Umschalt+J/L` Zeitlupe, K halten + J/L = Einzelbild. Rückwärts wird das Bild per
  Seek nachgeführt (so viele Bilder, wie der Browser schafft; bei seltenen Schlüsselbildern wenige), ohne Ton; ab 4× ebenfalls stumm.

## Programm in eigenem Fenster (zweiter Monitor)

* Knopf mit dem Pfeil unter dem Programm, Rechtsklick im Bild oder Strg+Umschalt+Ü. Vollbild: F, Doppelklick oder der Vollbild-Knopf im Hauptfenster (gibt den Klick per Capability Delegation weiter; der Browser verlangt für jedes Vollbild eine Nutzeraktion). Die Tasten des Hauptfensters gelten auch dort (`bindShortcuts(win)`), nur F und die Ziffern nicht.
* `store/programWindow.ts` öffnet, platziert und merkt sich den Ort (`choosePlace`, getestet), `ui/ProgramWindow.tsx` füllt das Fenster über ein React-Portal. Auf den anderen Monitor kommt es von selbst, wenn der Browser die Window Management API hat (Chrome, Edge) und die Rückfrage dazu erlaubt wurde; sonst zieht man es von Hand hinüber.
* Es wird nicht doppelt gerechnet: die Engine kopiert das fertige Programmbild in jeden `Mirror`. Die Vorschau rechnet dafür in der Auflösung, die das grösste Fenster braucht.
* Ist das Hauptfenster minimiert oder ein anderer Tab offen, hält der Browser dort Bildtakt und Videodekodierung an. Dann übernimmt das eigene Fenster beides (`engine.setHost`, `mediaPool.setDocument`), das Bild läuft weiter.

## Video-Scopes

* Reiter «Scopes» links vom Programm: Luma-Waveform, RGB-Parade, Vektorskop, jede Anzeige einzeln ein- und ausklappbar (Auswahl wird gemerkt). Neben der Waveform steht der Anteil der Bildpunkte am unteren und oberen Anschlag.
* `engine/scopes.ts` ist rein: `ImageData` → Häufigkeiten (`lumaWaveform`, `rgbParade`, `vectorscope`, `histogram`) → Leuchtspur als RGBA (`traceColumns`, `traceVector`). Luma und Chroma nach Rec. 709, 0–255 = 0–100 %. Tests mit Schwarz, Weiss, Rot, Grün, Blau in `engine/__tests__/scopes.test.ts`.
* `ui/Scopes.tsx` hängt sich als `Mirror` an die Engine und misst einen Abzug des fertigen Programmbilds mit höchstens 320 px Kantenlänge (ohne Glättung, also echte Bildpunkte). `renderFrame` bleibt unberührt. Ist der Reiter zu, ein anderes Bedienfeld maximiert oder der Tab verdeckt, wird nichts gerechnet; während Wiedergabe und Scrubben höchstens alle 60 ms.
* Grenze: gemessen wird das 8-Bit-Bild. Was die Kamera über 100 % aufgezeichnet hat, hat der Browser schon abgeschnitten.

## Lower-Third-Editor mit eigenen Vorlagen

* Schema in `model/types.ts` (`LowerThirdContent`): Inhalt (Hauptzeile, Unterzeile, Label), Stil (Farben, Deckkraft, Schrift, Grösse, Gewicht, Zeilenhöhe, Innenabstand, Eckenradius, Ausrichtung) und Animation (`none|fade|slideLeft|slideUp|wipe|pop`, eigene Ein-/Aus-Dauer in Frames). `model/lowerThird.ts` ist rein: `normalizeLowerThird` (Defaults/Klemmung, ältere `.nle.json` laden unverändert), `lowerThirdProgress`/`lowerThirdAnimState` (Frame → Position/Deckkraft, Easing aus `model/keyframes.ts` über `applyEase`), `applyStyle` («Vorlage anwenden» behält die Texte) und Vorlagenliste (anlegen, umbenennen, duplizieren, löschen, (de)serialisieren).
* Eigene Vorlagen liegen in `localStorage` (`nle.lowerThirdTemplates.v1`, `store/templateStore.ts`), unabhängig vom Projekt. Sie erscheinen in der Media-Bin unter «Eigene Vorlagen» und lassen sich auf die Timeline ziehen.
* Inspector: `ui/LowerThirdPanel.tsx` mit den Reitern Inhalt / Stil / Animation / Vorlagen. Regler und Farbwähler fassen Änderungen per `coalesce` zusammen; «Vorlage anwenden» ist ein Undo-Schritt.

## Quellmonitor

* Steht links neben dem Programm; Doppelklick auf ein Medium oder einen Timeline-Clip öffnet ihn. Weitere Reiter an derselben Stelle: Audio-Mixer (Umschalt+6) und Scopes (Umschalt+7); ein Klick auf den offenen Reiter klappt ihn ein.
* Zustand in `store/sourceViewerStore.ts` (Medium, Frame, In/Out, Markierungen je Medium), bewusst ausserhalb des `projectStore`: In/Out in der Quelle erzeugen keine Undo-Schritte.
* `engine/sourcePlayer.ts`: eigenes `<video>`, gebündelte Seeks; Wiedergabe in Quelle und Timeline schliessen sich aus. Dieselben Tasten wirken auf den Monitor, der aktiv ist (blauer Rahmen).
* Bild in die Timeline ziehen, oder über die Symbole nur Video bzw. nur Audio.

## Tempo, Rückwärts, Spuren sortieren, automatisches Relink (Modul 6)

* **Zeitabbildung** (`model/clipTime.ts`, rein): `Clip.speed` (0.1–10, fehlend = 1) und `Clip.reverse` (fehlend = false), nur für Video/Audio. Der Clip deckt `[srcIn, srcIn + duration·speed]` der Quelle ab. `sourceFrame(c, local)` = `srcIn + local·speed`, rückwärts `srcIn + (duration−1−local)·speed` (bei Tempo 1 exakt gespiegelt); die Funktion ist linear und gilt darum auch für Überblend-Partner ausserhalb des Clips. `evaluateFrame`, Trim (`trimLimits`/`trimClip`: vorwärts wirkt die linke, rückwärts die rechte Kante auf `srcIn`) und Split nutzen sie; `parseProject` setzt fehlende Felder auf 1 / false.
* **Ops**: `setClipSpeed` behält den überstrichenen Quellbereich, die Länge folgt dem Tempo (begrenzt durch den nächsten Clip und das Medienende); `setClipReverse`; `moveTrack(trackId, targetIndex)` (Index 0 = vorderste Ebene).
* **Ton**: Die Tonhöhe folgt dem Tempo (Vorschau und Export gleich), ausser der Clip hält sie, siehe unten. Rückwärts laufender Ton wird blockweise gelesen und umgedreht (`reverseStream`), im Export aus einem umgekehrten Puffer.
* **Export-Video** (`export/videoSources.ts`): Tempo ändert nur die Quellzeit je Frame, der sequenzielle Decoder kommt damit zurecht. Rückwärts verlangt Dekodieren ab dem Keyframe davor; ein Puffer von 12 Frames (`REVERSE_BANK_FRAMES`) macht das deutlich schneller (8 s, 720p, ein einziger Keyframe: 37 s → 8,7 s; vorwärts 3,3 s). Kosten bleiben stark vom GOP-Abstand abhängig.
* **UI**: Inspector «Geschwindigkeit» (0.5×/1×/2×, Slider mit `coalesce`, «Rückwärts»), Badge am Clip (`2×`, `↺`), gespiegelte Wellenform bei Rückwärts; Spurköpfe mit Pfeilen und Drag am Griff.
* **File-Handles** (`engine/fileHandles.ts`): Import über `showOpenFilePicker` bzw. Drop (`getAsFileSystemHandle`) legt das Handle in IndexedDB ab (Schlüssel = Asset-ID, nicht in der `.nle.json`). Beim Start und beim Öffnen eines Projekts verknüpft `autoRelink` fehlende Medien über `queryPermission`; beim Öffnen wird bei Bedarf `requestPermission` angefragt, sonst bietet der Relink-Dialog «Gemerkte Dateien öffnen». Name und Grösse müssen passen. Ohne API (Firefox, Safari) oder bei verschobenen Dateien bleibt der Dialog mit Name + Grösse.

### Tonhöhe halten
* **Modell**: `Clip.holdPitch: true` bei Audio-, Video- und Sequenz-Clips; fehlt = die Tonhöhe folgt dem Tempo wie bisher. Gespeichert wird nur `true`, ältere `.nle.json` bleiben unverändert. Bei Tempo 1 ohne Wirkung. Schalter im Inspector bei «Geschwindigkeit», im Dialog (Strg+R), im Kontextmenü und als Befehl `clip.holdPitch`; er gilt für Bild und Ton eines verknüpften Paars. In der Timeline steht dann `[150% ♪]`.
* **Eine Rechnung für alles**: `evaluateFrame` nennt für solche Clips die Quelle `hold:<tempo>:<quelle>` mit `rate: 1` und gespielter Zeit. `engine/pitchHold.ts` rechnet sie in Abschnitten von 4 s bei 48 kHz, in kleinen Schritten neben der Oberfläche; Wiedergabe, Export und verschachtelte Sequenzen lesen dieselben Abschnitte (`madeAudio.ts`, 192 MB). Ein Abschnitt hängt nur von Quelle und Tempo ab: Schneiden, Trimmen und Einsteigen mittendrin ändern am Klang nichts, und Wiedergabe und Export geben dieselben Samples aus (Tests `pitchHold.test.ts`; in Chrome mit WAV, MP3 und M4A höchstens −199 dBFS Unterschied). Die Uhr bleibt der `AudioContext`, das Bild läuft wie sonst mit.
* **Verfahren** (`engine/timeStretch.ts`, rein): Stücke von 40 ms, unverändert aus der Quelle, an der bestpassenden Stelle mit 10 ms Überblendung aneinandergesetzt (WSOLA). Gesucht wird der günstigste Weg durch einen ganzen Abschnitt; Schläge und Konsonanten sollen weder wegfallen noch doppelt kommen. Zwischen 50 und 150 % lag im Test kein Schlag mehr als 26 ms neben seiner Stelle in der Quelle, und die Abweichungen summieren sich nicht.
* **Rückwärts** braucht keinen Ausweg: Es ist derselbe gerechnete Ton, vom Ende her gelesen.
* **Grenzen**: 50–200 % klingen sauber. Darunter wird es körnig und einzelne Schläge kommen doppelt, darüber fallen zwangsläufig Laute weg; der Inspector sagt es. Auch bei 10 % und 1000 % stimmt die Tonhöhe, einen Ausweg gibt es für extreme Tempi nicht.
* **Ausweichweg**: Kann der Browser ein Medium nicht stückweise dekodieren, spielt ein Medienelement und hält die Tonhöhe auf seine Art (`preservesPitch`); rückwärts bleibt es dort wie bisher stumm. Der Export rechnet auch dann wie oben, klingt also etwas anders als die Vorschau.
* Beim Scrubben sind die Schnipsel immer in Originalhöhe. Im Shuttle (J/L) mit mehrfachem Tempo steigt die Höhe weiterhin.

## Keyframe-Kurven-Editor (Modul 2)

* **Modell** (`model/keyframes.ts`): `Keyframe.interpolation?: 'linear' | 'hold' | 'bezier'` und `bezier?: [x1, y1, x2, y2]` (CSS-`cubic-bezier`; x1/x2 auf 0…1 geklemmt, y darf überschwingen, −1…2). Die Kurve gilt für das Segment zwischen diesem und dem nächsten Keyframe. Ohne `interpolation` gilt das alte `ease` – ältere `.nle.json` laden unverändert (`normalizeKeyframes`).
* **Löser**: `cubicBezier(x1, y1, x2, y2, u)` mit Newton-Raphson (8 Schritte) und Bisektion als Rückfall; deterministisch, daher in Vorschau und Export identisch. Presets: Linear, Ease In, Ease Out, Ease In-Out, Sprung (Hold), Sanftes Überschwingen. `applyEase` nimmt weiter die alten Strings an (Lower-Third-Animationen).
* **Tempo/Rückwärts**: Keyframes liegen im lokalen Timeline-Raum des Clips, Tempo und Rückwärts verändern sie nicht (getestet).
* **UI**: pro animierbarer Eigenschaft Keyframe setzen/löschen, ‹ › zum vorigen/nächsten Keyframe und ∿ für den Kurveneditor (SVG, zwei Griffe mit Armen, Presets; ein Ziehen = ein Undo-Schritt).

## WebGL-Compositor mit Blend-Modi, LUTs und Effekten (Modul 7)

* **Aufbau**: `renderFrame(ctx, W, H, state, media)` hat dieselbe Signatur. `engine/backend.ts` wählt je Frame zwischen Canvas 2D und WebGL2 (`auto`: WebGL nur, wenn eine sichtbare Ebene einen Mischmodus ≠ normal, wirksame Farbe/Effekte oder einen GPU-Übergang hat, und immer mit Linear-Light; `gl`/`2d` erzwingen). Das WebGL-Ergebnis (`engine/gl/glCompositor.ts`) wird per `drawImage` ins 2D-Ziel kopiert – so laufen Vorschau und WebCodecs-Export (Offscreen, Skalierung auf Ausgabegrösse, sofortiges `VideoFrame.close()`) über denselben Weg. Der Export hat einen eigenen GL-Kontext (`glScope 'export'`), der danach freigegeben wird.
* **Shader** (`engine/gl/shaders.ts`): vormultiplizierte Quelle → Weichzeichnen/Schärfen → Belichtung → Temperatur/Tönung → Kontrast → Sättigung → 3D-LUT (Stärke) → Vignette → Mischmodus (`normal, multiply, screen, overlay, darken, lighten, add, difference`, W3C-Formel mit Alpha). Text und Lower Thirds werden in Zielauflösung gerastert und pixelgenau platziert (scharf, richtiges Premultiplied-Alpha). Übergangsebenen (Dissolve, Über Schwarz) erben Mischmodus und Effekte ihres Clips.
* **Ressourcen**: Texturen nur bei neuem Bild/Inhalt hochgeladen, LRU-Cache (Raster ≤ 32, 240 Frames unbenutzt, 384 MB; ebenso die Puffer der Übergänge), `deleteTexture` + `loseContext()` beim Aufräumen.
* **Fallback**: kein WebGL2, Kontextverlust (`webglcontextlost`, nach `restored` wieder aufgebaut) oder GL-Fehler (nach 3 in Folge dauerhaft aus) → still Canvas 2D. Solche Ersatzbilder kommen nicht in den Bild-Cache, nach der Rückkehr zeichnet Tagl das Bild von selbst neu, und der Export nennt am Schluss ihre Zahl. Dort wirken Mischmodi (`globalCompositeOperation`) sowie Belichtung/Kontrast/Sättigung/Weichzeichnen (`ctx.filter`, Näherung); LUT, Temperatur, Tönung, Vignette und Schärfen entfallen. Der Inspector warnt, wenn WebGL2 fehlt.
* **Modell**: `Clip.blend?`, `Clip.fx?` (exposure ±4 Blenden, contrast/saturation/temperature/tint ±1, lutId/lutIntensity, blur/vignette/sharpen 0…1), `Project.luts?` (Base64 8 Bit). Gespeichert werden nur Abweichungen; alte Dateien laden neutral; ungültige Werte werden beim Laden bereinigt.
* **SVG**: Mit Linear-Light und GPU-Übergängen werden sie wie Text in Zielauflösung gerastert (scharf wie in Canvas 2D), sonst wie bisher in ihrer eigenen Grösse. Ohne `width`/`height` im SVG setzt `loadImage` sie, sonst nimmt WebGL das Bild nicht an.
* **LUTs** (`model/cube.ts`): `.cube`-Import (`LUT_3D_SIZE` 2…65, `TITLE`, `DOMAIN_MIN/MAX`, Werte auf 0…1 geklemmt, keine 1D-LUTs, Fehlermeldung im Inspector).
* **Linear-Light** (`Project.colorSpace: 'linear'`, je Sequenz; fehlt = `'srgb'` wie bisher; Schalter im Inspector unter «Farbe & Effekte» und ohne Auswahl unter «Sequenz»):
  * *Was sich ändert:* Belichtung (eine Blende = doppelt so viel Licht), Deckkraft, Überblendungen, Mischmodi, Vignette, Weichzeichnen, Schärfen und Skalieren rechnen mit Lichtmengen statt mit kodierten Werten. Weissabgleich, Kontrast, Sättigung und LUT sind für kodierte Werte gemacht und bekommen sie weiterhin. Werte über Weiss werden wie in sRGB abgeschnitten.
  * *Ablauf:* Jedes neue Bild wird nach dem Hochladen einmal in eine Textur mit vormultiplizierter Lichtmenge umgerechnet (`SRGB8_ALPHA8`: 8 Bit wie die Quelle, die GPU liefert beim Abtasten Licht). Gemischt wird in `RGBA16F`, erst der letzte Schritt aufs Canvas kodiert zurück. Der Shader ist eine zweite Übersetzung mit `LINEAR`; ohne `LINEAR` ist er unverändert, sRGB-Projekte bleiben deshalb bitgleich.
  * *Ohne `EXT_color_buffer_float`* (oder wenn der Treiber trotzdem nicht hineinzeichnen kann, `rendersFloat` probiert es aus) sind die Puffer `SRGB8_ALPHA8` statt gewöhnliches `RGBA8`: gleich viel Speicher, die GPU mischt darin ebenfalls mit Licht, und die Stufen liegen dort, wo das Auge sie braucht. In `RGBA8` blieben von den 64 dunkelsten Helligkeiten 14 übrig. Der Inspector weist auf die 8 Bit hin.
  * *Weg:* Mit Linear-Light laufen alle Bilder mit Inhalt über WebGL, sonst spränge das Bild beim Wechsel. Canvas 2D (Fallback) mischt weiter in sRGB; der Inspector warnt, wenn WebGL2 fehlt.
  * *Neutral:* Bilder und Videos in Originalgrösse bleiben ohne Effekte auf jeden Wert genau gleich, Vorschau und Export ebenso. Skaliertes Material und weiche Textränder sehen etwas anders aus, weil auch dort mit Licht gemittelt wird.
  * *Referenz:* `gradePixel(…, 'linear')`, `srgbToLinear`, `linearToSrgb` in `model/color.ts`; Tests `linearLight.test.ts`, `linearTarget.test.ts` (nachgebautes WebGL), `fallback.test.ts`.
* **Grenzen**: Kein Farbmanagement und kein HDR, gerechnet wird mit sRGB-Werten 0…1 (kodiert oder als Licht); Videofarbumwandlung liegt beim Browser; 8-Bit-LUT-Ablage (65³ ≈ 1,1 MB Base64 im Projekt); Weichzeichner einstufig (Radius bis 5 % der Bildhöhe); Mischmodi wirken gegen das gesamte darunterliegende Bild; ein WebGL-Kontext pro Vorschau/Export (GPU kann bei Tab-Wechsel den Kontext entziehen → vorübergehend Canvas 2D).

## Codec-Lücke beim Export (MP4/Audio)
- `export/codecInfo.ts` (rein): `pickAudioCodec` (MP4: AAC → Opus; WebM: Opus), `exportHint`, `describeCodecs`, `probeAudioSupport` (`AudioEncoder.isConfigSupported` für `mp4a.40.2` und `opus`).
- Export-Dialog prüft beim Öffnen und vor dem Export; bei MP4 + Opus erscheint ein Hinweis mit Knopf «Auf WebM (VP9/Opus) umstellen». `ExportResult.codecs` nennt die tatsächlich geschriebenen Codecs (Anzeige «Geschrieben: MP4 · H.264 + Opus»).

## Untertitel (Captions)
- Spurtyp und Clip-Typ `caption` (ein Cue = ein Clip, Text/Sprecher in `clip.caption`), Stil pro Spur (`Track.caption`: Schrift, Grösse, Position unten/Mitte/oben, Ausrichtung, Hintergrundbox + Deckkraft, Abstand, Sprecher anzeigen). Alte `.nle.json` laden unverändert.
- **Stil pro Cue** (`clip.caption.style`, optional): überschreibt einzelne Felder des Spurstils, alles andere kommt weiter von der Spur (`mergeCaptionStyle`). Ungültige Felder fallen weg, ein leerer Stil wird nicht gespeichert, ein Wert wie auf der Spur gilt nicht als Abweichung (`patchCaptionOverride`). Inspector «Stil nur für diesen Untertitel»: übernommene Werte matt, eigene hervorgehoben, ↺ je Zeile und «Auf Spurstil zurücksetzen» als eigener Undo-Schritt. Ein gelber Punkt markiert solche Cues in Liste und Timeline. Teilen, Kopieren und «Attribute einfügen» nehmen den Stil mit, «Attribute zurücksetzen» entfernt ihn.
- **Ausrichtung** links/rechts setzt den Block an diese Bildseite (5 % Rand) und richtet die Zeilen dort aus, wie `align` in WebVTT. Die Breite steht erst beim Zeichnen fest, deshalb gilt die Lage für die Kante (`VisualLayer.anchor`), nicht für die Mitte.
- `model/captions.ts` (rein): `parseSrt`/`parseVtt`/`exportSrt`/`exportVtt`, ms↔Frames (Ende exklusiv), BOM, CRLF, mehrzeilig, VTT `NOTE/STYLE/REGION`, `<v Name>`. Überlappende Cues werden beim Import abgeschnitten. SRT enthält den Sprecher nicht, VTT als `<v>`. Stil (Spur und Cue) steht nur im Projekt: Export schreibt Text und Zeiten, Formatierung in importierten Dateien (`{\an8}`, `<font>`, Cue-Einstellungen) wird überlesen.
- Darstellung: `evaluate.ts` macht aus aktiven Cues Text-Ebenen (scharf im WebGL- und 2D-Pfad). UI: Media-Bin/Topbar «Untertitel importieren/exportieren (.srt/.vtt)», Inspector mit Textfeld, Beginn/Ende, «Am Playhead teilen», «Neu am Playhead», Cue-Liste, Stil des Cues und der Spur (`ui/CaptionPanel.tsx`).

## O-Töne aus Tun (Übergabe mit Text)
- **Ablauf** (`store/handoff.ts`): In Tun (`/lab/tun`) legt «An Tagl» den fertigen Ton (WAV, −23 LUFS), die Wörter mit Zeiten und die Marker in IndexedDB `dbz-handoff` unter `clip` ab. Ein BroadcastChannel gleichen Namens fragt, ob Tagl offen ist: Der zuletzt benutzte Tab setzt den O-Ton am Playhead ein, sonst öffnet Tun `/lab/tagl?hand=clip`. So arbeiten nie zwei Tabs an derselben Sicherung.
- **Einsetzen**: ein Undo-Schritt, freie Tonspur, Rolle Dialog, Untertitel auf einer freien Untertitelspur, beides gruppiert, danach steht der Playhead am Ende des O-Tons.
- **Nochmals übergeben = ersetzen** (`model/handoff.ts`, rein): Tun gibt demselben O-Ton jedes Mal dieselbe Kennung, sie steht hier als `Asset.handoff.id`. `placeHandoff` sucht den Clip dazu: genau einer in der offenen Sequenz, sonst genau einer im übrigen Projekt (dann wird er dort ersetzt, die Ansicht bleibt). Liegen mehrere Fassungen da, zählt die jüngste. Gelöscht, mehrfach vorhanden (kopiert, geschnitten) oder auf gesperrter Spur: neu am Playhead. Alles ist ein Undo-Schritt.
  - *Lage*: Der Anfang bleibt stehen, ebenso Spur, Pegel, Blenden, Tempo, Richtung, Gruppe und ein eigener Name. Ungekürzte Ränder zeigen den ganzen neuen O-Ton, gekürzte bleiben beim selben Wort, Pegelpunkte ebenso. Dafür liefert Tun die Stücke mit (`parts`: Aufnahme, Stelle, Dauer, Stelle im O-Ton), `moveBetween` rechnet um; ohne sie gilt die gleiche Zeit. Der Clip reicht höchstens bis zum nächsten auf seiner Spur, nichts anderes verschiebt sich, wird er kürzer, bleibt eine Lücke.
  - *Untertitel*: Jeder merkt sich seine Wörter (`caption.words`). Passt sein Wortlaut noch dazu, folgt er dem neuen Text: gleicher Wortlaut rückt nur mit (samt eigener Zeiten und Stil), sonst entsteht er neu. In Tagl geänderte bleiben, gelöschte bleiben weg, auf gesperrten Spuren ändert sich nichts.
  - *Marken* (`Marker.src`): neu gesetzt und umbenannt nach Tun; Farbe, Notiz und eigener Name bleiben, gelöschte bleiben weg.
  - Die frühere Fassung verlässt das Projekt, sobald kein Clip sie mehr zeigt. «Untertitel aus dem O-Ton-Text» bildet weiterhin alles neu, auch Geändertes.
- **Rückmeldung**: `{t:'done', id, n, replaced, added, clips:[{id, how:'replaced'|'new', why?:'deleted'|'many'|'locked', sequence?, short?, older?}], name, error?, text?}`, auch vom neu geöffneten Tab (mit der `id` aus dem Eintrag). Fehler: `empty`, `expired` (über 12 Stunden), `newer` (neuere Fassung von Tun, der Eintrag bleibt liegen), `broken`, `sound` (nicht lesbar, die anderen gehen trotzdem), `failed`. Übergaben laufen nacheinander, und erst, wenn nach dem Start das letzte Projekt wieder da ist.
- **Text gehört zum Medium** (`Asset.transcript`, `model/transcript.ts`): Untertitel entstehen daraus für den sichtbaren Ausschnitt. Nach dem Trimmen oder einem anderen Tempo bildet «Untertitel aus dem O-Ton-Text» (Rechtsklick auf den Clip, Befehl `caption.fromText`) sie neu; ersetzt werden nur Untertitel mit derselben Herkunft (`caption.src`). Regeln in `CUE_RULES`: zwei Zeilen zu 37 Zeichen, 1 bis 6 Sekunden, Sprecherwechsel und Pausen ab 0,7 s trennen. Rückwärts laufende Clips bekommen keine.
- **Ton ohne Datei** (`Asset.kept`): Der Inhalt liegt im Speicher für gemerkte Dateien und wird beim Laden von selbst verknüpft. Die Projektdatei enthält ihn nicht: Für einen anderen Computer im Media-Bin per Rechtsklick «Als Datei sichern» und dort neu verknüpfen. Was kein offenes Projekt braucht, fällt nach 60 Tagen weg.

## Einstellungsebenen und isolierte Gruppen
- Clip-Typ `adjustment` (nur auf Grafikspuren) mit denselben `fx`/`blend`/Deckkraft wie andere Clips. Im WebGL-Compositor liest sie das bisherige Summenbild (Kopie des Zielpuffers), wendet die Farb-/Effekt-Pipeline an und schreibt mit Deckkraft/Mischmodus zurück. Clip-Grenzen, Fades und Dissolve-Übergänge wirken über die Deckkraft. Transform (ausser Deckkraft) wird ignoriert.
- Spurgruppen (`Project.groups`, `Track.groupId`, `model/groups.ts`): zusammenhängende Spuren; ist eine Gruppe `isolated`, wird sie zuerst in einen eigenen transparenten Framebuffer gerendert, Mischmodi und Einstellungsebenen darin wirken nur auf die Gruppe; danach wird das Ergebnis mit Gruppen-Mischmodus und -Deckkraft aufgelegt. UI: Spurmenü (⋯), Inspector «Spurgruppen» (ohne Auswahl).
- **Gruppen in Gruppen:** `Track.groupId` nennt die innerste Gruppe, `TrackGroup.parentGroupId` die nächste äussere (fehlt = in keiner; ältere Dateien bleiben Zeichen für Zeichen gleich). Höchstens vier Ebenen (`MAX_GROUP_DEPTH`). `normalizeGroups` läuft bei jedem commit und beim Laden: löst Ringe und Verweise ins Leere, nimmt zu tiefe Spuren in die tiefste erlaubte Gruppe, hält die Spuren jeder Gruppe samt Untergruppen zusammen. `canNest` sagt, was erlaubt ist.
  - Spurmenü: «Untergruppe in «…» anlegen», «Aus Gruppe «…» lösen» (eine Ebene hinauf, die Spur liegt danach am näheren Rand), «Zu Gruppe «…» hinzufügen». Inspector: «Liegt in». Je ein Undo-Schritt. Der Spurkopf zeigt je Ebene einen gelben Strich.
  - `moveTrack` und neue Spuren (`settleTrack`): Mitten in einer Gruppe gehört die Spur dazu, sonst behält sie die Gruppen, an die sie grenzt. Eine Gruppe mit einer einzigen Spur zieht mit.
  - Auswertung: `VisualLayer.group` = innerste isolierte Gruppe, `FrameState.groups[…].parentGroupId` = die nächste isolierte darum (nicht isolierte werden übersprungen). Beides steht damit auch im Bild-Schlüssel (`frameKey`).
  - Zeichnen: `walkGroups` (`engine/nesting.ts`) gibt für beide Wege die Reihenfolge vor: äussere öffnen, innere zuerst schliessen.
- GL: Hauptziel ist ein Framebuffer (am Ende `blitFramebuffer` auf das Canvas), dazu `back` (Hintergrundkopie) und ein Vorrat an Zwischenpuffern (`take`/`give`) für offene Gruppen und die Seiten der GPU-Übergänge: so viele, wie gleichzeitig nötig sind; was 240 Bilder lang niemand braucht, wird frei. `configure`, `dispose()` und `webglcontextlost` geben alle frei, nach `restored` entstehen sie neu; der Export (`glScope = 'export'`) nutzt denselben Weg.
- Eine Einstellungsebene in einer Gruppe tauscht das Bild darunter aus, die Deckkraft bleibt. Sie als zweite Schicht darüberzulegen (wie bis Dezember 2026) machte halbtransparente Stellen deckender; auf dem deckenden Hauptbild ist beides dasselbe.
- Canvas-2D-Fallback: Einstellungsebenen nur als Näherung (`ctx.filter`: Belichtung, Kontrast, Sättigung, Weichzeichnen + Mischmodus); Inspector warnt. Gruppen laufen über einen Stapel eigener Canvas. «Addieren» über Halbtransparentem in einer Gruppe ist hier ebenfalls nur eine Näherung. `auto` wählt WebGL nur, wenn eine Einstellungsebene wirksam ist oder eine Gruppe Mischmodus/Deckkraft hat.

## Anregungen aus anderen Editoren (Master-Uhr, Befehle, Schnittarten, Austausch, Cache)
Nur Ideen übernommen (kein Fremdcode).
- **Audio als Master-Uhr** (`engine/clock.ts`, rein): Das Bild folgt `AudioContext.currentTime` (abzüglich `outputLatency`, max. 400 ms) statt `performance.now()`. Die Uhr rechnet mit Zuwächsen; fällt das Audio aus (Kontext suspendiert, > 0,3 s ohne Fortschritt) oder springt es, läuft die Systemuhr bis zum nächsten `rebase`. Ohne laufenden AudioContext Systemuhr. Diagnose: `__nlePlayback.clockSource()`.
- **Command-Register** (`store/commandCore.ts` rein, `store/commands.ts`): jede Aktion hat ID, Parameter-Schema (Typ, Bereich, erlaubte Werte; unbekannte Felder werden abgelehnt) und optional Kürzel/Alias. Tastatur, Kontextmenüs, Befehlssuche (Strg+Alt+K), Hilfe (F1), Tests und `globalThis.__nleCommands.list()/exec(id, params)` laufen über denselben Weg; `exec` liefert JSON (`ok`, `code`: unknown/invalid/disabled/error).
- **Slip, Slide, Drei-Punkt** (`model/trimEdits.ts`, rein; Tests `trimEdits.test.ts`): klemmen auf Nachbarn, Quellreserve (inkl. Tempo/Rückwärts) und Mindestlänge 1 Frame.
- **Austausch** (`model/interchange.ts`, rein; Dialogteil `ui/InterchangeSection.tsx`): Export-Dialog «Schnittliste». Übertragen wird der Schnitt, also welches Medium wann läuft, mit welchem Tempo, und die Überblendungen.
  - *EDL*: CMX3600, NON-DROP, eine Datei je Spur, Record ab 01:00:00:00, Reel-Namen ≤ 8 Zeichen, Tempo als M2 (rückwärts negativ, der Quellbereich steht aufsteigend). Eine Überblendung ist ein `D`-Ereignis, das wie üblich an ihrem ersten Bild beginnt, also vor dem Schnitt; fehlt dem kommenden Clip davor das Material, beginnt sie am Schnitt. GPU-Übergänge ebenso, mit `* EFFECT NAME: …`.
  - *OpenTimelineIO* (`.otio`): alle Spuren (V1, V2 …, A1, A2 …; stumme und ausgeblendete mit `enabled: false`), Clips, Lücken, Überblendungen, GPU-Übergänge als `Custom_Transition`, Tempo als `LinearTimeWarp`, Marken, relative Medienverweise. `source_range` hat die Länge in der Spur; das Tempo ändert daran nichts, so will es OTIO. Rückwärts beginnt der Bereich am unteren Ende der Quelle.
  - *Verschachtelte Sequenzen in OTIO*: ein `Stack` mit Namen, eigenen Spuren, eigener Bildrate und Marken, an der Stelle eines Clips; Ausschnitt, Tempo und Übergänge hat er wie ein Clip. Bild und Ton sind auch in Tagl zwei Clips: Der Stapel auf der Bildspur enthält die Bildspuren, der auf der Tonspur die Tonspuren. Zusammen gehören sie über `sequenceId` und `link` in den Metadaten (`nle`), dort stehen auch die genauen Zahlen.
  - *… und in der EDL* (`model/cutList.ts`): Standard ist auflösen. An ihrer Stelle stehen die Medien, die sie dort zeigt, mit umgerechneter Quellzeit, verrechnetem Tempo (auch verschachtelt und rückwärts), den Überblendungen im Ausschnitt und der Herkunft als `* AUS SEQUENZ: Intro > Trailer`. Liegen in ihr Spuren übereinander, gibt es je Ebene eine EDL: Die unterste (V1, A1) kommt zu den übrigen Clips der äusseren Spur, die weiteren stehen als «Ebene 2 …» in der Spurwahl. Ohne Häkchen, zu tief (mehr als 4 Ebenen) oder im Kreis: eine Kommentarzeile `* FEHLT: <Record-In> <Record-Out> SEQUENZ, …`. So stehen dort auch Titel, Einblender und deaktivierte Clips, immer hinter einem Ereignis; Kommentare vor dem ersten lehnt mindestens der EDL-Leser von OTIO ab.
  - *Was nicht mitkommt* (`model/losses.ts`): Der Dialog zählt für beide Formate auf, was angenähert ist und was fehlt, jede Stelle mit Sequenz, Zeit und Namen: Titel, Untertitel, Einstellungsebenen, Effekte, Bewegung, Mischmodi, Blenden, Pegel, Mixer, gehaltene Tonhöhe, zu tiefe Sequenzen, Übergänge ohne Material, an den Rand einer Sequenz fallende Schnitte, gerundete Zeiten.
  - *Geprüft*: mit der offiziellen Bibliothek (OpenTimelineIO 0.18.1). Sie liest die `.otio`, zeigt in jedem Bild dasselbe Medium an derselben Stelle wie Tagl und schreibt daraus dieselbe EDL wie Tagl. Dazu ein Zufallstest mit bis zu dreifach verschachtelten Projekten (`interchangeNested.test.ts`), der beide Formate wieder einliest und Bild für Bild vergleicht. Nicht geprüft: Import in Sony Hive, Premiere oder Resolve.
  - *Bis zum 25.12.2026* war die `.otio` unbrauchbar: Die Bibliothek konnte sie nicht öffnen (Feld von `Clip.1` unter dem Namen `Clip.2`), und Clips mit anderem Tempo hatten eine falsche Länge.
- **Inhaltsbasierter Cache** (`engine/frameKey.ts`, `frameCache.ts`, rein): Der Schlüssel ist der kanonische Text aller bildbestimmenden Eigenschaften samt Farbraum (ohne Frame-Nummer und Clip-IDs; Quellzeit nur bei Video), also ohne Kollisionsrisiko. Vorschau: im Stillstand/Scrubben gerenderte Frames werden als `ImageBitmap` gespeichert (LRU, 192 MB / 160 Frames) und beim erneuten Besuch sofort gezeigt; bei Wiedergabe ist der Cache aus. Er wird bei Relink und Schriftladen geleert (`__nleFrameCache.stats()/clear()`). Export: Ist der Inhalt gleich wie beim Frame davor (Standbild, ruhender Titel), entfallen Dekodieren und Compositing; der Encoder bekommt trotzdem einen Frame. Bei Videomaterial greift das nicht, weil sich die Quellzeit je Frame ändert.
