// The exact 8ef536f /WoldFlowr/ review artifact predates the published-shell
// catalog. Pin its original precache identity and the SHA-256 of all 13 files.
export const legacyBuild = '8ef536f1a623260956fd9e694d1c76c089182b06';
export const legacyCacheHash = '640276a4e7c6b513e0b369333088a3f727034f5348f38fc3396ddd990853166f';
export const legacyFiles: ReadonlyArray<readonly [url: string, integrity: string]> = [
  ['index.html', 'sha256-Xp8JbJpYMPKG91T5F9RA03DiR9yZiZUnjjLdNlzRw4U='],
  ['assets/index-D57PWd_A.js', 'sha256-uiKeJeJRGahIj3NsmaBsRFH7eDFOzvhgvnEihnHsWjU='],
  ['assets/index-D30xg5MX.css', 'sha256-sszLF/ldxMcXRJDSxr1XqKTjRN6mkvxXD9Emqv8pdlk='],
  ['assets/fsrs-7-BuaVDPdp.js', 'sha256-zHpQ/3Gv8frFMHeg7x58c3Xd7JV+Pcn5SO67GR/TTw0='],
  ['assets/fsrs-6-DGNGc7xT.js', 'sha256-iQcY27ja6Y16PRFh+4446IcAhVIiNAFS2Krkfz8RptE='],
  ['assets/fsrs-5-C7SdLQRB.js', 'sha256-C+HgzLsQQLjUSjvv+9HNQYbNGoHH9lOufB+v4V9w/eM='],
  ['assets/fsrs-4dot5-QSjXr7tM.js', 'sha256-P2mh0D2n0PW56bpi6VPil8HwNLlO5yDNk16c5UMvpoE='],
  ['assets/fsrs-4-U7LUXe2t.js', 'sha256-mlSqdDDZ/AHNuiO9t+1qmvOACzDNeVbnz34Ks32QPqo='],
  ['assets/fsrs-3-COBsCV3F.js', 'sha256-ulc4DESnaCTFnxBj/rG112Hnex+C7JcU7girxhmgig0='],
  ['icons/wordflow-512.png', 'sha256-xbV0RKDrIszNk7RWfy/wN8+bJS0WJhHgpad3V4HQxrw='],
  ['icons/wordflow-192.png', 'sha256-tu+96oPyUY7Uar2usDETForU+Uls+FX3Q1JN5RH+F5o='],
  ['icons/apple-touch-icon.png', 'sha256-WJRmYLRkMwwLHA2zcibjmA4KLn9xNkegop5rx0aGfkg='],
  ['manifest.webmanifest', 'sha256-rtx4qphAMQYKgHJ6an19AhJTDAC/u6G8jJD3Q9Q0YwI='],
];
