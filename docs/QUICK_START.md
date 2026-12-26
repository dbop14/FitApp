# Quick Start Guide - Development Workflow

## Initial Setup (One-Time)

✅ **Completed:**
- Git repository initialized
- `main` set up as the only long-lived branch
- `.gitignore` configured
- `.env.example` template created
- Version v1.0.0 tagged

## Daily Development Workflow

### Starting Work on a New Feature

```bash
# 1. Start from an up-to-date main
git checkout main
git pull origin main

# 2. Create feature branch
git checkout -b feature/my-new-feature

# 3. Make changes, commit frequently
git add <files>
git commit -m "Add feature: description"

# 4. Push the branch to GitHub
git push -u origin feature/my-new-feature
```

### Finishing a Feature

```bash
# 1. Ensure all changes are committed and pushed
git status
git push

# 2. Open a pull request to main, and merge it once tested
gh pr create --base main

# 3. Update main and delete the feature branch
git checkout main
git pull origin main
git branch -d feature/my-new-feature
git push origin --delete feature/my-new-feature
```

### Deploying to Production

Production builds from `main` on GitHub, so merge the pull request first.

```bash
# 1. Tag the release (version numbers and CHANGELOG.md are updated in the pull request)
git checkout main
git pull origin main
git tag -a v1.1.0 -m "Release v1.1.0"
git push origin v1.1.0

# 2. Deploy (see production/README.md)
```

## Environment Setup

1. Copy `.env.example` to `.env`
2. Fill in your actual values
3. Never commit `.env` files

## Need Help?

- See [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md) for the detailed workflow
- See `CHANGELOG.md` for version history

