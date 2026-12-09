-- Profile photo: a small square JPEG/PNG/WebP (resized in the browser to 320 px) stored with
-- the user, so it works without a separate file store. Only the timestamp is readable from
-- tenant code (to build the image URL); the image is served by /api/users/:id/photo.
alter table users add column if not exists photo text;
alter table users add column if not exists photo_updated_at timestamptz;
grant select (photo_updated_at) on users to app_user;

