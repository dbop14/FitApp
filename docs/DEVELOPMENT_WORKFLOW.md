# FitApp Development Workflow Guide

This document outlines the Git workflow and branching strategy for FitApp development.

## Branch Structure

```
main (production)
  ├── feature/new-feature-name
  └── fix/bug-name
```

`main` is the only long-lived branch. Production builds from it, so it should always be deployable. All other branches are short-lived: they start from `main`, merge back through a pull request, and are then deleted.

There is no `develop` branch in this workflow. Older docs may still mention one.

## Workflow

```bash
# 1. Start from an up-to-date main
git checkout main
git pull origin main
git checkout -b feature/your-feature-name

# 2. Commit your changes and push the branch
git add <files>
git commit -m "Add feature: description of changes"
git push -u origin feature/your-feature-name

# 3. Test on the dev stack (see development/README.md)

# 4. Open a pull request to main, and merge it once tested
gh pr create --base main

# 5. Deploy production from main (see production/README.md)
```

Urgent fixes follow the same steps on a `fix/*` branch.

To mark a release, tag `main` after merging (see [Version Tagging](#version-tagging)).

## Commit Message Guidelines

Use clear, descriptive commit messages:

```
Add feature: User profile picture upload
Fix: Leaderboard calculation error
Update: Improve error handling in API routes
Refactor: Simplify challenge creation logic
Docs: Update deployment instructions
```

## Version Tagging

We use [Semantic Versioning](https://semver.org/):
- **MAJOR** (v2.0.0): Breaking changes
- **MINOR** (v1.1.0): New features, backwards compatible
- **PATCH** (v1.0.1): Bug fixes, backwards compatible

### Creating a Tag

```bash
# Annotated tag (recommended)
git tag -a v1.0.0 -m "Release version 1.0.0"

# Push tags to remote
git push origin v1.0.0

# Push all tags
git push origin --tags
```

### Viewing Tags

```bash
# List all tags
git tag -l

# View tag details
git show v1.0.0
```

## Pre-Deployment Checklist

Before merging to `main`:

- [ ] All code reviewed (if working in a team)
- [ ] All tests pass (if you have tests)
- [ ] No debug code or console.logs in production code
- [ ] Environment variables documented in `.env.example`
- [ ] Database migrations tested (if any)
- [ ] Version numbers updated
- [ ] CHANGELOG.md updated
- [ ] Documentation updated
- [ ] Docker images built and tested
- [ ] Manual testing completed

## Environment Management

### Development
- Use `.env` file (not committed to Git)
- Copy from `.env.example` and fill in values
- Use `NODE_ENV=development`

### Production
- Set environment variables in Docker Compose or deployment platform
- Use `NODE_ENV=production`
- Never commit production secrets

## Quick Reference Commands

```bash
# Check current branch
git branch

# View commit history
git log --oneline --graph --all

# View differences
git diff

# Stash changes (save for later)
git stash
git stash pop

# Undo last commit (keep changes)
git reset --soft HEAD~1

# View remote branches
git branch -r

# Fetch latest from remote
git fetch origin

# Update current branch
git pull origin main
```

## Troubleshooting

### Merge Conflicts
```bash
# If you have conflicts during merge
git status  # See conflicted files
# Edit files to resolve conflicts
git add <resolved-files>
git commit
```

### Undo Last Commit
```bash
# Keep changes, undo commit
git reset --soft HEAD~1

# Discard changes, undo commit
git reset --hard HEAD~1
```

### Switch Branches with Uncommitted Changes
```bash
# Save changes temporarily
git stash
git checkout other-branch
# Later, restore changes
git stash pop
```

## Best Practices

1. **Commit Often**: Small, logical commits are easier to review and revert
2. **Write Clear Messages**: Future you (and your team) will thank you
3. **Keep main Stable**: Only merge tested, working code
4. **Use Feature Branches**: Never commit directly to `main`
5. **Test Before Merging**: Always test your changes before merging
6. **Update Documentation**: Keep docs in sync with code changes
7. **Tag Releases**: Always tag production releases for easy rollback

