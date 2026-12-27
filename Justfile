default:
    @just --list

# Type check and lint
check:
    bun run typecheck
    bun run lint

# Apply the formatter and safe lint fixes
format:
    bun run format

# Run the tests
test:
    bun run test

# Build dist/
build:
    bun run build
