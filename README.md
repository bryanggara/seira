# Evidence for seira-bot/seira#997

Screenshots of the composer's `:` emoji list, taken by `.github/workflows/emoji-997-shots.yml` on GitHub-hosted runners.
Each side checks the app out at the commit in `emoji-997/shas.env` and drives it in the isolated fixture from
`docs/verification/chat-ui.md`: a fake engine, a test bot named Pepper and a throwaway data directory. No real
account, name or message appears. The pictures land in `shots/`; this branch never goes into a pull request.

The `regression` job runs the new tests twice on one runner: once with the code of the previous revision put back
(`OLD_SHA`), once on the new revision (`AFTER_SHA`). Both logs land in `shots/` as `regression-*.txt`.
