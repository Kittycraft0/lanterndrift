"""Our own small drawings, and pictures one pack borrows from the other. make.py runs this at its end; it also works alone."""
import os, shutil
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))

BAGUETTE = ['......##.', '....##yy#', '...#yywo#', '..#ywyo#.', '.#yywo#..', '#ywyo#...', '#yyo#....', '#oo#.....', '.##......']
FULL = {'#': (84, 46, 14), 'y': (240, 182, 72), 'w': (255, 240, 184), 'o': (200, 128, 38)}
EMPTY = {'#': (12, 11, 12), 'y': (44, 40, 40), 'w': (58, 52, 50), 'o': (34, 31, 31)}

def run():
    # Hunger: empty, full, half (the half that goes last is the right one), nine pixels each, four times enlarged.
    sheet = Image.new('RGBA', (27, 9))
    for y, line in enumerate(BAGUETTE):
        for x, c in enumerate(line):
            if c == '.': continue
            sheet.putpixel((x, y), EMPTY[c] + (255,))
            sheet.putpixel((x + 9, y), FULL[c] + (255,))
            if x >= 4: sheet.putpixel((x + 18, y), FULL[c] + (255,))
    sheet.resize((108, 36), Image.NEAREST).save(os.path.join(HERE, 'png', 'ui', 'baguette.png'), optimize=True)
    # The main pack has only five stages of cracks, so both use the ten of Pixel Perfection.
    for i in range(10):
        shutil.copyfile(os.path.join(HERE, 'png', 'pixel', f'destroy_stage_{i}.png'), os.path.join(HERE, 'png', 'refined', f'destroy_stage_{i}.png'))

if __name__ == '__main__': run()
