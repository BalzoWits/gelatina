# Gelatina

Pagina statica: scegli un oggetto (o carichi un tuo STL/3MF/OBJ), un blob rosa ci si trasforma e il risultato si scarica pronto da stampare: forme morbide, base piatta e faccina in rilievo o incisa.

## Come funziona

Tutto passa da un campo di distanza con segno ([js/sdf.js](js/sdf.js)):

1. la forma diventa una griglia di distanze: le forme della libreria sono funzioni, i modelli caricati si voxelizzano col numero di avvolgimento lungo colonne verticali (regge anche pezzi sovrapposti), poi la trasformata di distanza esatta;
2. **Quanto è molle**: sfocatura gaussiana della griglia. Gli spigoli si arrotondano e le parti sottili si sciolgono; un piccolo gonfiaggio compensa il restringimento;
3. **Quanto si siede**: la gelatina si allarga alla base e si abbassa;
4. taglio piatto sotto, faccina proiettata sul davanti (-Y), che segue la superficie;
5. `Manifold.levelSet` (manifold-3d) trasforma il campo in una mesh chiusa.

La trasformazione animata si calcola su griglie rade, interpolando la distanza fra la forma vecchia e quella nuova, e viene mostrata prima che la mesh vera sia pronta. Il tremolio (respiro, colpetti, inclinazione verso il mouse) è nello shader e non tocca la geometria esportata. La faccina nella vista si colora per pixel: il disegno 2D arriva allo shader come texture.

"Faccina in un altro colore" esporta un 3MF con corpo e faccina come oggetti separati: intarsio se è incisa, pezzo appoggiato se è in rilievo. I file non contengono impostazioni di stampa.

## File

- `index.html`, `style.css`, `icon.svg`
- `js/app.js`: scena three.js, comandi, download
- `js/sdf.js`: motore (niente DOM, gira anche in node)
- `js/worker.js`: manifold nel worker
- `js/loaders.js`: lettura STL/3MF/OBJ (da render-maker)
- `js/export.js`: STL e 3MF (da stamp-roller)
- `lib/`: three 0.187, manifold-3d 3.5.5

## Prove

- `node test/node-test.mjs`: tutte le forme, faccine a due colori, modello da mesh, fotogrammi
- `node test/e2e.mjs`: Chrome headless (playwright-core di Documents/officina), screenshot in `out/`

In locale serve un server qualsiasi (i moduli non vanno da `file://`). `/torna.js` esiste solo su balzowits.github.io.

## Pubblicazione

`powershell -File publish.ps1 "messaggio"` (gh api, albero completo, esclude node_modules e out). Il repo `BalzoWits/gelatina` va creato prima, con Pages attivo su main e il topic `stampa-3d` per la pagina iniziale.
