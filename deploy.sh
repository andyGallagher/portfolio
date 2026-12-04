#!/usr/bin/env bash
# Deploys the site to S3 and invalidates CloudFront.
#
#   ./deploy.sh            build, upload, invalidate
#   ./deploy.sh --dry-run  build, then show what would be uploaded
#
# Uses your default AWS credentials (override with AWS_PROFILE).
set -euo pipefail

BUCKET="profile-ab4383fa-517b-4185-9d03-7aa831b5817f"
DISTRIBUTION_ID="E17GBFKXMMS60E" # www.andy-gallagher.com

# Posts that are Vite projects: built, then their dist/ is deployed in place
# of the source directory.
VITE_POSTS=(
    "blog/web-audio-madness-negative-playback-rate"
    "blog/todd-edwards-breakdowns"
)

DRY_RUN=false
case "${1:-}" in
    "") ;;
    --dry-run) DRY_RUN=true ;;
    *)
        echo "usage: $0 [--dry-run]" >&2
        exit 1
        ;;
esac

cd "$(dirname "$0")"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# Static files, minus anything that isn't part of the site.
excludes=(
    --exclude ".git"
    --exclude ".gitignore"
    --exclude ".DS_Store"
    --exclude "node_modules"
    --exclude "/package.json"
    --exclude "/sitemap.js"
    --exclude "/deploy.sh"
)
for post in "${VITE_POSTS[@]}"; do
    excludes+=(--exclude "/$post")
done
rsync -a "${excludes[@]}" ./ "$STAGE/"

for post in "${VITE_POSTS[@]}"; do
    echo "==> building $post"
    (
        cd "$post"
        pnpm install --frozen-lockfile
        pnpm exec vite build --base="/$post/"
    )
    mkdir -p "$STAGE/$post"
    rsync -a --exclude ".DS_Store" "$post/dist/" "$STAGE/$post/"
done

if $DRY_RUN; then
    echo "==> dry run: would upload to s3://$BUCKET"
    aws s3 sync "$STAGE/" "s3://$BUCKET/" --dryrun
    exit 0
fi

echo "==> uploading to s3://$BUCKET"
aws s3 sync "$STAGE/" "s3://$BUCKET/"

echo "==> invalidating CloudFront $DISTRIBUTION_ID"
aws cloudfront create-invalidation \
    --distribution-id "$DISTRIBUTION_ID" \
    --paths "/*" \
    --query "Invalidation.Id" \
    --output text

echo "deployed: https://www.andy-gallagher.com/"
