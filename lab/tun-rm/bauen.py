#!/usr/bin/env python3
"""Baut lab/tun-rm/wortwissen.gz: Wortschatz und Wortfolgen für die rumantsche Texterkennung in lab/tun.html (Aufbau: README.md).
Aufruf:  python3 bauen.py <ordner corpora> [<ordner common-voice>]
  corpora       https://github.com/ProSvizraRumantscha/corpora (La Quotidiana 1997–2008, CC0)
  common-voice  https://github.com/common-voice/common-voice   (Sätze in server/data/rm-*, CC0), kann fehlen
Braucht numpy und rund 3 GB Arbeitsspeicher, dauert etwa zwei Minuten."""
import array, collections, glob, gzip, html, os, re, struct, sys, xml.etree.ElementTree as ET
import numpy as np

IDIOME = ['rm-sursilv', 'rm-vallader', 'rm-rumgr', 'rm-surmiran', 'rm-puter', 'rm-sutsilv']      # Reihenfolge auch in core (WordLM.tune)
BUCHST = 'a-zàáâäèéêëìíîïòóôöùúûüçñ'
MINDEST, PAARE, DREIER, STUFE = 5, 400000, 300000, 16
WORT = re.compile(rf"[{BUCHST}ß]+(?:-[{BUCHST}ß]+)*'?|\d+(?:['’.]\d+)*|[.!?:;]", re.I)
KURZ = set('dr prof sen jun st nr tel art resp ca etc p a s v m'.split())
EINZELN = set('a e i o u è é à ò'.split())


def saetze(text):
    """Text in Sätze aus Wörtern zerlegen; l' und d' sind eigene Wörter, Zahlen werden <num>."""
    t = re.sub('[’`´‘]', "'", html.unescape(text)); t = ' '.join(re.sub(r'(\w)-\s*\n\s*(\w)', r'\1\2', t).split()); alle, satz = [], []
    for m in WORT.finditer(t):
        w = m.group(0)
        if w in '.!?:;':
            if w == '.' and satz and (len(satz[-1]) < 3 or satz[-1].lower() in KURZ): continue
            if satz: alle.append(satz); satz = []
        else: satz.append('<num>' if w[0].isdigit() else w)
    if satz: alle.append(satz)
    return alle


def lesen(corpora, cv):
    nr = {'<s>': 0, '</s>': 1, '<num>': 2}; ids, idiom = array.array('i'), array.array('b'); gross = collections.Counter()
    def dazu(ss, v):
        for s in ss:
            ids.append(0); idiom.append(v)
            for w in s: ids.append(nr.setdefault(w.lower(), len(nr))); idiom.append(v)
            ids.append(1); idiom.append(v); gross.update(w for w in s[1:] if w != w.lower())
    for f in sorted(glob.glob(os.path.join(corpora, 'la_quotidiana', '*.xml'))):
        for doc in ET.parse(f).getroot().findall('DOC'):
            v = doc.attrib['{http://www.w3.org/XML/1998/namespace}lang']
            if v in IDIOME:
                for p in doc.find('TEXT').findall('P'): dazu(saetze(p.text or ''), IDIOME.index(v))
        print(os.path.basename(f), len(ids), 'Wörter', flush=True)
    for v in ('rm-sursilv', 'rm-vallader'):
        f = cv and os.path.join(cv, 'server', 'data', v, 'sentence-collector.txt')
        if f and os.path.exists(f):
            for z in open(f, encoding='utf-8'): dazu(saetze(z), IDIOME.index(v))
    return list(nr), np.frombuffer(ids, np.int32), np.frombuffer(idiom, np.int8), gross


def wortschatz(w, ids):
    """Häufige, sauber geschriebene Wörter. Nummern nach Häufigkeitsstufe, darin alphabetisch: kleine Zahlen für häufige Wörter, gemeinsame Anfänge nur einmal."""
    c = np.bincount(ids, minlength=len(w)); sauber = re.compile(rf"^[{BUCHST}]+(?:-[{BUCHST}]+)*'?$")
    gut = [i for i in range(3, len(w)) if c[i] >= MINDEST and sauber.match(w[i]) and (len(w[i]) > 1 or w[i] in EINZELN) and len(w[i]) <= 28 and not re.search(r'(.)\1\1', w[i])]
    gut.sort(key=lambda i: (-int(np.log2(c[i])), w[i])); neu = np.full(len(w), 3, np.int64); neu[:3] = [0, 1, 2]; neu[gut] = np.arange(4, 4 + len(gut))
    return ['<s>', '</s>', '<num>', '<unk>'] + [w[i] for i in gut], neu[ids]


def folgen(x, M, D2=.8, D3=.85):
    """Wortpaare und Dreierfolgen zählen, glätten (Kneser-Ney) und auf die nützlichsten ausdünnen."""
    ok = x[:-1] != 1; bk, bc = np.unique(x[:-1][ok] * M + x[1:][ok], return_counts=True)
    a, b, c = x[:-2], x[1:-1], x[2:]; ok = (a != 1) & (b != 1); tk, tc = np.unique((a[ok] * M + b[ok]) * M + c[ok], return_counts=True)
    h, w = bk // M, bk % M; vor = np.bincount(w, minlength=M).astype(float); vor[0] = 0; pu = vor + .05 * (vor > 0); pu /= pu.sum()
    H = np.bincount(h, weights=bc, minlength=M); bo = D2 * np.bincount(h, minlength=M) / np.maximum(H, 1); p2 = (bc - D2) / H[h] + bo[h] * pu[w]
    nutzen = bc * (np.log(p2) - np.log(bo[h] * pu[w])); nutzen[(w == 0) | (w == 3)] = -1
    ci = np.searchsorted(bk, tk // M); w3 = tk % M; bi = np.searchsorted(bk, (tk // M % M) * M + w3); C = bc[ci]
    p3 = (tc - D3) / C + (D3 * np.bincount(ci, minlength=len(bk)) / bc)[ci] * p2[bi]; n3 = tc * (np.log(p3) - np.log(p2[bi])); n3[(w3 == 0) | (w3 == 3) | (tc < 2)] = -1
    k3 = np.sort(np.argpartition(-n3, DREIER)[:DREIER]); k3 = k3[n3[k3] > 0]; noetig = np.zeros(len(bk), bool); noetig[np.unique(ci[k3])] = True
    k2 = np.argpartition(-nutzen, PAARE)[:PAARE]; m = np.zeros(len(bk), bool); m[k2[nutzen[k2] > 0]] = True; m |= noetig; m[w == 0] = False
    rest = lambda n, p, q, l: np.maximum(1 - np.bincount(n, weights=p, minlength=l), 1e-6) / np.maximum(1 - np.bincount(n, weights=q, minlength=l), 1e-6)      # Rückfallgewicht, damit alles zusammen 1 gibt
    bo = rest(h[m], p2[m], pu[w[m]], M); unten = np.where(m[bi[k3]], p2[bi[k3]], bo[h[bi[k3]]] * pu[w3[k3]]); bo2 = rest(ci[k3], p3[k3], unten, len(bk))
    ln = lambda v: np.log(np.maximum(v, 1e-12)); return dict(lu=ln(pu), bo=ln(bo), bk=bk[m], lp2=ln(p2[m]), bo2=ln(np.where(noetig, bo2, 1))[m], tk=tk[k3], lp3=ln(p3[k3]))


def schreibweise(w, c, gross):
    """0 klein, 1 Erster Buchstabe gross, 2 GANZ GROSS, 3 Beide-Teile gross: was im Satzinnern überwiegt."""
    form = np.zeros(len(w), np.uint8); je = collections.defaultdict(collections.Counter)
    for g, n in gross.items():
        if n > 1: je[g.lower()][g] += n
    for i, x in enumerate(w):
        if i > 3 and x in je and sum(je[x].values()) >= c[i] * .5:
            f = je[x].most_common(1)[0][0]; form[i] = 2 if f == x.upper() and len(x) > 1 else 3 if '-' in x and f == '-'.join(t[:1].upper() + t[1:] for t in x.split('-')) else 1
    return form


def varint(a):
    out = bytearray()
    for v in np.asarray(a, np.int64).tolist():
        while v > 127: out.append(v & 127 | 128); v >>= 7
        out.append(v)
    return bytes(out)


def main():
    w, ids, idiom, gross = lesen(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None); w, x = wortschatz(w, ids); M = len(w); m = folgen(x, M); c = np.bincount(x, minlength=M)
    lp = lambda l: np.clip(np.round(-l * STUFE), 0, 255).astype(np.uint8).tobytes(); bo = lambda l: np.clip(np.round(l * STUFE) + 128, 0, 255).astype(np.uint8).tobytes()
    cv = np.stack([np.bincount(x[idiom == v], minlength=M) for v in range(6)], 1).astype(float); rate = (cv + .02) / cv.sum(0); s4 = np.clip(np.round(rate / rate.sum(1, keepdims=True) * 15), 0, 15).astype(np.uint8); s4[:4] = 2
    pre, suf, ch, vor = [], [], bytearray(), ''
    for s in w[4:]:
        k = len(os.path.commonprefix([s, vor])); pre.append(k); suf.append(len(s) - k); ch += s[k:].encode('latin-1'); vor = s
    luecke = lambda n, v: np.where(np.concatenate([[True], n[1:] != n[:-1]]), v, v - np.concatenate([[0], v[:-1]]))
    h, w2 = m['bk'] // M, m['bk'] % M; ci, w3 = np.searchsorted(m['bk'], m['tk'] // M), m['tk'] % M; n3 = np.bincount(ci, minlength=len(h))
    teile = [bytes(pre), bytes(suf), bytes(ch), schreibweise(w, c, gross).tobytes(), lp(m['lu']), bo(m['bo']), varint(np.bincount(h, minlength=M)), varint(luecke(h, w2)), lp(m['lp2']), varint(n3), bo(m['bo2'][n3 > 0]), varint(luecke(ci, w3)), lp(m['lp3']), (s4[:, 0::2] << 4 | s4[:, 1::2]).T.tobytes()]
    roh = struct.pack('<4sIIII', b'TLM1', M, len(h), len(w3), len(teile)) + struct.pack('<%dI' % len(teile), *map(len, teile)) + b''.join(teile)
    ziel = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'wortwissen.gz'); open(ziel, 'wb').write(gzip.compress(roh, 9, mtime=0)); print(M - 4, 'Wörter', len(h), 'Paare', len(w3), 'Dreierfolgen', os.path.getsize(ziel), 'Bytes')


if __name__ == '__main__': main()
