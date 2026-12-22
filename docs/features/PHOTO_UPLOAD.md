# Challenge Photo Upload Feature

## Overview
This feature allows users to upload profile photos when creating challenges, and admins to manage these photos after creation.

## Features

### 1. Photo Upload During Challenge Creation
- Users can upload a photo when creating a new challenge
- Supported formats: JPG, PNG, GIF, WebP (the app converts other photos, such as HEIC, when the browser can open them)
- Maximum file size: 5MB
- Photo preview before upload
- Option to remove selected photo before submission

### 2. Admin Photo Management
- Challenge admins can update the challenge photo at any time
- Admins can delete existing photos
- Admin-only access control
- Real-time photo updates

### 3. Photo Display
- Challenge photos are displayed in challenge cards
- Fallback to default icon when no photo is available
- Responsive image display with proper error handling

## Technical Implementation

### Backend Changes

#### 1. Challenge Model Update
- Added `photo` field to store photo URL
- Field type: String (stores file path)

#### 2. File Upload Middleware (`middleware/upload.js`)
- Uses Multer for file handling
- Stores photos in `uploads/challenges/`, creating the folder when it is missing
- Checks the file's content and picks the stored extension itself; the client's name and type are ignored. SVG is refused
- 5MB file size limit
- Unique filename generation

#### 3. New API Endpoints
- `POST /api/challenge/:challengeId/photo` - Upload new photo (Challenge Admin only)
- `PUT /api/challenge/:challengeId/photo` - Update photo (Challenge Admin only)
- `DELETE /api/challenge/:challengeId/photo` - Delete photo (Challenge Admin only)

#### 4. Static File Serving
- Added `/uploads` route to serve uploaded files
- Photos accessible via `/uploads/challenges/filename.ext`
- Sent with `nosniff` and a policy that stops any file from running as a page

### Frontend Changes

#### 1. ChallengeForm Component
- Added photo upload field with preview
- File validation and error handling
- Photo upload after challenge creation
- If only the photo fails, the challenge is kept and the user is told to add a photo later

#### 2. ChallengePhotoManager Component
- Admin interface for photo management
- Upload, update, and delete functionality
- Real-time preview and validation
- Admin permission verification

#### 3. Chat Page Updates
- Challenge cards now display photos
- Fallback icons for challenges without photos
- Consistent layout with photo integration

## Setup Requirements

### 1. Install Dependencies
```bash
cd fitapp-backend
npm install multer
```

### 2. Ensure Proper Permissions
- Backend container needs write access to uploads directory
- Frontend needs access to backend API for photo serving

## Usage

### For Challenge Creators
1. Fill out challenge creation form
2. Click "Choose File" to select a photo
3. Preview the selected photo
4. Submit the form (photo uploads automatically)

### For Challenge Admins
1. Access challenge management interface
2. Use "Manage Photo" option
3. Upload new photo or delete existing one
4. Changes apply immediately

## Security Features

- Admin-only access control for photo updates
- File type validation by content (JPG, PNG, GIF, WebP)
- File size limits (5MB max)
- Secure file naming (prevents path traversal)

## Error Handling

- Graceful fallback for missing photos
- User-friendly error messages
- Photo upload failures don't prevent challenge creation
- Automatic cleanup on failed uploads

## Future Enhancements

- Image compression and optimization
- Multiple photo support
- Photo cropping and editing
- Cloud storage integration
- CDN support for better performance
