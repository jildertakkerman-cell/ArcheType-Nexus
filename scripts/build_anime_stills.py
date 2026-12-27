"""Build the stills for the anime theaters (assets/js/anime-theater.js) in the pages' Lore Archives.

For every episode linked in a page's .anime-theater-episodes list this:
  1. downloads the video's own preview picture from YouTube (1280px, or 640px when there is no larger one);
  2. writes <video ID>.webp (up to 1232px, twice the player's width) and <video ID>-small.webp (256px, the list);
  3. uploads them to gs://yugioh-card-images-archetype-nexus/lore/v1/anime/ with a one-year immutable
     Cache-Control. Files already there are left alone, so a re-encode needs a new folder.

The site can't show YouTube's pictures directly: the Content-Security-Policy in netlify.toml doesn't allow them.

Usage (from the repo root):  python scripts/build_anime_stills.py [--stage DIR] [--no-upload]
Needs Pillow, and gsutil logged in with write access to the bucket.
"""
import argparse, concurrent.futures as cf, glob, io, os, re, subprocess, sys, tempfile, urllib.error, urllib.request

from PIL import Image

DEST = 'gs://yugioh-card-images-archetype-nexus/lore/v1/anime/'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def episode_ids():
    ids = set()
    for path in glob.glob(os.path.join(ROOT, 'pages', '*.html')):
        with open(path, encoding='utf-8') as f:
            for block in re.findall(r'<ol class="anime-theater-episodes">(.*?)</ol>', f.read(), re.S):
                ids.update(re.findall(r'youtube\.com/watch\?v=([\w-]{11})', block))
    return sorted(ids)


def picture(video):
    for name in ('maxresdefault', 'sddefault'):
        try:
            with urllib.request.urlopen(f'https://i.ytimg.com/vi/{video}/{name}.jpg', timeout=60) as r:
                img = Image.open(io.BytesIO(r.read())).convert('RGB')
        except urllib.error.HTTPError as e:
            if e.code == 404:
                continue
            raise
        height = round(img.width * 9 / 16)   # sddefault is 4:3, with black bars above and below
        top = (img.height - height) // 2
        return img.crop((0, top, img.width, top + height))
    raise RuntimeError(f'no preview picture for {video}')


def encode(video, stage):
    img = picture(video)
    for suffix, width, quality in (('', min(1232, img.width), 80), ('-small', 256, 78)):
        size = (width, round(width * 9 / 16))
        img.resize(size, Image.LANCZOS).save(os.path.join(stage, f'{video}{suffix}.webp'), 'WEBP', quality=quality, method=6)
    return video, img.width


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--stage', default=os.path.join(tempfile.gettempdir(), 'anime-stills-stage'))
    ap.add_argument('--no-upload', action='store_true')
    args = ap.parse_args()
    os.makedirs(args.stage, exist_ok=True)

    ids = episode_ids()
    if not ids:
        sys.exit('No .anime-theater-episodes lists found in pages/')
    with cf.ThreadPoolExecutor(8) as pool:
        for video, width in pool.map(lambda v: encode(v, args.stage), ids):
            print(video, f'{width}px source')
    files = [os.path.join(args.stage, f'{v}{s}.webp') for v in ids for s in ('', '-small')]
    print(f'{len(ids)} episodes, {sum(map(os.path.getsize, files)) // 1024} KB')

    if not args.no_upload:
        gsutil = 'gsutil.cmd' if os.name == 'nt' else 'gsutil'
        subprocess.run([gsutil, '-m', '-q', '-h', 'Cache-Control:public, max-age=31536000, immutable',
                        '-h', 'Content-Type:image/webp', 'cp', '-n', *files, DEST], check=True)
        print('uploaded to', DEST)


if __name__ == '__main__':
    main()
