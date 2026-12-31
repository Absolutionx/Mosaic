"""Mosaic UI: Selawik (Microsoft, SIL OFL 1.1) for Linux, where text on dark comes out thinner than on Windows.
Each letter's outline is thickened by a few units (of 2048 per em) and the line height set to Segoe UI's;
letter widths match Segoe UI's, and so does the spacing of letter pairs (Selawik has none of its own, and its
semibold follows an older, wider Segoe UI), both measured on Windows into linux-font-spacing.json. Usage: python3 scripts/make-linux-font.py <@fontsource/selawik/files> <output dir>
Needs: pip install fonttools brotli skia-pathops, and the npm package @fontsource/selawik."""
import json, os, sys, unicodedata
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.ttLib import TTFont
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.cu2quPen import Cu2QuPen
import pathops
GROW = {400: 14, 600: 10, 700: 7}  # measured against Segoe UI in Mosaic on Windows, at 16px
STYLE = {400: 'Regular', 600: 'SemiBold', 700: 'Bold'}
SPACING = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'linux-font-spacing.json'), encoding='utf-8'))
BASE = {}
def plain(code): return unicodedata.normalize('NFD', chr(code))[0]  # an accented letter is spaced like its base
def add_kerning(font, weight):
    letters = {}
    for code, name in font.getBestCmap().items(): letters.setdefault(plain(code), set()).add(name)
    seen = set(); rules = []
    for first, rows in SPACING['kern'][str(weight)].items():
        for value, seconds in rows.items():
            for a in sorted(letters.get(first, ())):
                for b in sorted(set().union(*(letters.get(c, ()) for c in seconds))):
                    if (a, b) not in seen: seen.add((a, b)); rules.append(f'pos {a} {b} {value};')
    if rules: addOpenTypeFeaturesFromString(font, 'languagesystem DFLT dflt; languagesystem latn dflt; feature kern {' + '\n'.join(rules) + '} kern;', tables=['GPOS'])
def grow(path, by):
    line = pathops.Path(path)
    line.stroke(by * 2, pathops.LineCap.BUTT_CAP, pathops.LineJoin.MITER_JOIN, 4)
    line.convertConicsToQuads()
    out = pathops.op(path, line, pathops.PathOp.UNION)
    out.convertConicsToQuads()
    return out
def make(src, dst, weight, by):
    font = TTFont(src); glyf = font['glyf']; hmtx = font['hmtx']; gs = font.getGlyphSet(); new = {}
    # name -> (sideways scale, shift, width). the figure 1 keeps its shape and only loses the space around it
    fit = {}
    want = SPACING['widths'].get(str(weight), {})
    base = {c: hmtx[n][0] for c, n in ((chr(k), n) for k, n in font.getBestCmap().items()) if c in want}
    base = {**BASE.setdefault(weight, base), **base}  # the latin-ext file has no plain letters: use the latin file's
    for code, name in font.getBestCmap().items():
        c = plain(code); old = hmtx[name][0]
        if c in want and c in base and base[c] == old:
            fit[name] = (1, (want[c] - old) / 3, want[c]) if c == '1' else (want[c] / old, 0, want[c])
    for name in font.getGlyphOrder():
        path = pathops.Path(); gs[name].draw(path.getPen(glyphSet=gs))  # accented letters become one outline
        sx, dx, _ = fit.get(name, (1, 0, 0))
        if (sx, dx) != (1, 0): path = path.transform(sx, 0, 0, 1, dx, 0)
        pen = TTGlyphPen(None)
        if len(list(path.segments)):
            path.simplify(fix_winding=True); grow(path, by).draw(Cu2QuPen(pen, 1.0, reverse_direction=False))
        new[name] = pen.glyph()
    for name, g in new.items():
        glyf[name] = g
        if g.numberOfContours: g.recalcBounds(glyf)
        hmtx[name] = (fit[name][2] if name in fit else hmtx[name][0], getattr(g, 'xMin', 0) or 0)
    h, o = font['hhea'], font['OS/2']
    h.ascent, h.descent, h.lineGap = 2210, -514, 0
    o.sTypoAscender, o.sTypoDescender, o.sTypoLineGap, o.usWinAscent, o.usWinDescent = 2210, -514, 0, 2210, 514
    # the licence asks for a different name on a changed font
    s = STYLE[weight]; names = {1: 'Mosaic UI', 16: 'Mosaic UI', 2: s, 17: s, 3: f'Mosaic UI {s} 1.0', 4: f'Mosaic UI {s}', 6: f'MosaicUI-{s}'}
    font['name'].names = [r for r in font['name'].names if r.nameID != 7]
    for r in font['name'].names:
        if r.nameID in names: r.string = names[r.nameID]
    add_kerning(font, weight)
    font.flavor = 'woff2'; font.save(dst)
if __name__ == '__main__':
    src, out = sys.argv[1:3]
    for sub, short in (('latin', 'latin'), ('extra', 'latin-ext')):
        for w, by in GROW.items(): make(f'{src}/selawik-{sub}-{w}-normal.woff2', f'{out}/mosaic-ui-{short}-{w}.woff2', w, by)
