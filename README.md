# CoD4 Squad Stats

Live Call of Duty 4 stats for our squad, built from the server's `games_mp.log`.

- `parse-log.js`: reads one or more `games_mp.log` files and writes `datasets/*.json`.
- `aliases.json`: merges gamertags into one player, drops players, and lists the local squad.
- `page/index.html`: the dashboard page.
- `build-site.js` + `site-shell.html`: build the static site in `docs/` (served by GitHub Pages).

```
node parse-log.js path/to/games_mp.log
node build-site.js
```

A scheduled task on the host PC runs both every few minutes and pushes when the stats change.
