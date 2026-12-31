# runonly

Run only the tests a pull request can break. One GitHub Actions step, shadow mode first.

Package manager: npm.

## Commands

- test: `npm test`

## Layout

- `src/`
- `test/`

## Rules

- Run `npm test` before you say a change is done.
- Never commit secrets or `.env` files.
