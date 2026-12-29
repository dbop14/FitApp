# Development Environment - Quick Start

## First Time Setup

1. **Navigate to development directory:**
   ```bash
   cd development
   ```

2. **Create .env file:**
   ```bash
   # Copy the example
   cp .env.example .env
   
   # Edit with your values
   nano .env  # or use your preferred editor
   ```

3. **Fill in required values in .env:**
   - `BOT_PASSWORD` - Your bot password
   - `GOOGLE_CLIENT_ID` - Your Google OAuth client ID (get from Google Cloud Console)
   - `GOOGLE_CLIENT_SECRET` - Your Google OAuth secret (get from Google Cloud Console)
   - `GOOGLE_REDIRECT_URI` - OAuth callback URL (e.g., `https://fitappbackenddev.herringm.com/api/auth/google/callback`)
   - `FRONTEND_URL` - Frontend URL (e.g., `https://fitappdev.herringm.com` or `http://localhost:5174`)
   - `JWT_SECRET` - Secret key for JWT tokens (use a strong random string in production)
   - `TOKEN_ENCRYPTION_KEY` - Encrypts stored connection tokens; create with `openssl rand -base64 32`
   - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` - Push notification keys
   - `VITE_GOOGLE_CLIENT_ID` - Same as `GOOGLE_CLIENT_ID` (for frontend)
   
   **Note:** If you see "deleted_client" error, see `UPDATE_GOOGLE_OAUTH.md` for instructions to get new credentials.

4. **Deploy:**
   ```bash
   # Linux/Mac
   chmod +x deploy.sh
   ./deploy.sh
   
   # Windows PowerShell
   .\deploy.ps1
   ```

## Daily Usage

### Start Development Environment
```bash
docker-compose up -d
```

### Stop Development Environment
```bash
docker-compose down
```

### View Logs
```bash
# All services
docker-compose logs -f

# Specific service
docker-compose logs -f backend
docker-compose logs -f frontend
```

### Restart After Code Changes
```bash
# Usually not needed - hot reload handles it
# But if needed:
docker-compose restart backend
```

## Access Points

- **Frontend**: http://localhost:5174
- **Backend API**: http://localhost:3001
- **Chat Server**: http://localhost:8009
- **Database**: localhost:27017

## Development Workflow

1. Make changes to code in:
   - `../fitapp-backend/` - Backend changes
   - `../fitapp-frontend/` - Frontend changes
   - `../fitapp-bot/` - Bot changes

2. Changes are automatically reflected (hot reload)

3. Test your changes

4. Commit to a feature branch started from `main`:
   ```bash
   git add <files>
   git commit -m "Your changes"
   git push -u origin feature/your-feature-name
   ```

5. Open a pull request to `main`, and merge it once tested. Production builds from `main`. See [DEVELOPMENT_WORKFLOW.md](../docs/DEVELOPMENT_WORKFLOW.md).

## Troubleshooting

### Port Already in Use
If ports 3000, 5173, or 8008 are already in use:
- Stop other containers using those ports
- Or modify ports in `docker-compose.yml`

### Changes Not Reflecting
- Check that volumes are mounted correctly
- Restart the service: `docker-compose restart [service]`
- Check file permissions

### Database Issues
- Database is isolated in `mongo_data_dev` volume
- To reset: `docker-compose down -v` (WARNING: deletes data)

