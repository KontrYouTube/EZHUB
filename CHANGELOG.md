# Changelog

Changes in this public-source distribution are documented here. The upstream ClubShell history and the private club's release history are not reproduced.

## Unreleased — administration interface motion

- Introduce the Glass & Motion visual treatment in dark and light themes, using the existing public wallpapers.
- Animate route entry and stagger newly mounted cards; show shimmer placeholders while computer and statistics data loads.
- Apply a responsive 12-column/4-column grid, larger typography hierarchy, visibly animated wallpapers, and layered translucent surfaces.
- Keep heartbeat updates on the existing nodes and honour reduced-motion preferences.
- Add mock-browser and contract checks with synthetic data only; no production configuration or signing materials are included.

## v0.1.0-preview — initial source preview

- Import the EZHUB development snapshot (Windows client 1.1.7 candidate) into a repository with a separate history.
- Include kiosk web UI, administration web UI, Windows agent, backend, tests and development assets.
- Replace production endpoints and publisher anchors with non-routable examples and sample public keys.
- Add MIT attribution, public development guidance, contribution and security policies, and graduation-project documentation.
- Capture six reproducible client and administration UI screenshots from isolated test fixtures.
- Establish a roadmap for reproducible self-hosting and recovery.

**Limitations:** source-only prerelease; no production credentials, signed Windows installers, or guaranteed deployment compatibility. Windows build and real-device acceptance are not yet validated. See the README for safety boundaries.
