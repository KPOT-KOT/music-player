const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const config = require('./config.json');
const app = express();

// Parse comma-separated directories into indexed root entries
const MUSIC_ROOTS = String(config.musicDirs || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)
  .map((dirPath, index) => {
    const absPath = path.resolve(dirPath);
    return {
      index,
      name: path.basename(absPath) || absPath,
      absPath
    };
  });

// Parse comma-separated extensions
const ALLOWED_EXTS = new Set(
  String(config.allowedExtensions || '')
    .split(',')
    .map(ext => ext.trim().toLowerCase())
    .filter(Boolean)
    .map(ext => (ext.startsWith('.') ? ext : `.${ext}`))
);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

function resolveSafeLocation(rootIdxRaw, relPath = '') {
  const rootIdx = Number(rootIdxRaw);
  if (!Number.isInteger(rootIdx) || rootIdx < 0 || rootIdx >= MUSIC_ROOTS.length) {
    throw new Error('Invalid music directory');
  }

  const root = MUSIC_ROOTS[rootIdx];
  const cleaned = String(relPath).replace(/^\/+/, '');
  const resolved = path.resolve(root.absPath, cleaned);

  if (resolved !== root.absPath && !resolved.startsWith(root.absPath + path.sep)) {
    throw new Error('Invalid path');
  }

  return { root, absPath: resolved, relPath: cleaned };
}

async function getTracks(rootIdx, dirPath, recursive = false, baseRel = '') {
  let results = [];
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dirPath, entry.name);
    const relPath = baseRel ? `${baseRel}/${entry.name}` : entry.name;

    if (entry.isDirectory() && recursive) {
      const subTracks = await getTracks(rootIdx, fullPath, true, relPath);
      results = results.concat(subTracks);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_EXTS.has(ext)) {
        results.push({
          rootIdx,
          name: path.parse(entry.name).name,
          fileName: entry.name,
          relPath
        });
      }
    }
  }
  return results;
}

app.get('/', async (req, res) => {
  try {
    const hasRoot = req.query.root !== undefined && req.query.root !== '';
    const recursive = req.query.recursive === '1';

    // Top-level view: show all configured directories
    if (!hasRoot) {
      let tracks = [];
      if (recursive) {
        for (const root of MUSIC_ROOTS) {
          if (fs.existsSync(root.absPath)) {
            const rootTracks = await getTracks(root.index, root.absPath, true, '');
            tracks = tracks.concat(rootTracks);
          }
        }
        tracks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      }

      return res.render('index', {
        atTopLevel: true,
        rootIdx: '',
        currentDir: '',
        breadcrumbs: [{ name: 'Home', href: '/' }],
        folders: MUSIC_ROOTS.map(r => ({
          name: r.name,
          href: `/?root=${r.index}`
        })),
        tracks,
        recursive
      });
    }

    const relDir = req.query.dir || '';
    const { root, absPath } = resolveSafeLocation(req.query.root, relDir);

    const entries = await fsp.readdir(absPath, { withFileTypes: true });
    const folders = entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => {
        const nextRel = relDir ? `${relDir}/${e.name}` : e.name;
        return {
          name: e.name,
          href: `/?root=${root.index}&dir=${encodeURIComponent(nextRel)}`
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const tracks = await getTracks(root.index, absPath, recursive, relDir);
    tracks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const breadcrumbs = [
      { name: 'Home', href: '/' },
      { name: root.name, href: `/?root=${root.index}` }
    ];
    const parts = relDir ? relDir.split('/').filter(Boolean) : [];
    parts.forEach((part, idx) => {
      const subRel = parts.slice(0, idx + 1).join('/');
      breadcrumbs.push({
        name: part,
        href: `/?root=${root.index}&dir=${encodeURIComponent(subRel)}`
      });
    });

    res.render('index', {
      atTopLevel: false,
      rootIdx: root.index,
      currentDir: relDir,
      breadcrumbs,
      folders,
      tracks,
      recursive
    });
  } catch (err) {
    res.status(400).send(`Error: ${err.message}`);
  }
});

app.get('/stream', (req, res) => {
  try {
    const { root, file } = req.query;
    if (root === undefined || !file) {
      return res.status(400).send('Missing root or file parameter');
    }

    const { absPath } = resolveSafeLocation(root, file);
    const ext = path.extname(absPath).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      return res.status(403).send('Unsupported file type');
    }

    res.sendFile(absPath);
  } catch (err) {
    res.status(400).send('Invalid file path');
  }
});

app.listen(config.port, '0.0.0.0', () => {
  console.log(`Music server running at http://0.0.0.0:${config.port}`);
  MUSIC_ROOTS.forEach(r => console.log(`  [${r.index}] ${r.absPath}`));
});