#!/bin/sh
# Alpine-based image uses /bin/sh (busybox ash), not bash
set -e

# Set default backend URL if not provided (host:port format, no protocol)
export BACKEND_URL="${BACKEND_URL:-backend:8000}"

echo "Configuring nginx with BACKEND_URL: ${BACKEND_URL}"

# 512m floor keeps large backup imports working when only the backend has UPLOAD_MAX_MB set.
if [ -z "${CLIENT_MAX_BODY_SIZE:-}" ]; then
    CLIENT_MAX_BODY_SIZE=$(awk -v upload="${UPLOAD_MAX_MB:-100}" -v file="${FILE_UPLOAD_MAX_MB:-100}" 'BEGIN {
        limit = (upload + 0 > file + 0 ? upload + 0 : file + 0)
        limit = int(limit) + 2
        print (limit < 512 ? 512 : limit) "m"
    }')
fi

# Replace only our custom placeholder and preserve nginx runtime vars like $http_upgrade
ESCAPED_BACKEND_URL=$(printf '%s\n' "$BACKEND_URL" | sed 's/[\/&]/\\&/g')
ESCAPED_CLIENT_MAX_BODY_SIZE=$(printf '%s\n' "$CLIENT_MAX_BODY_SIZE" | sed 's/[\/&]/\\&/g')
# Docker's embedded DNS accepts service names directly. Other platforms may
# rely on libc search domains, so preserve their startup name resolution.
BACKEND_RESOLVER_CONFIG=""
BACKEND_RESOLVE=""
if awk '$1 == "nameserver" && $2 == "127.0.0.11" { found = 1 } END { exit !found }' /etc/resolv.conf; then
    BACKEND_RESOLVER_CONFIG="resolver 127.0.0.11 valid=5s ipv6=off;"
    BACKEND_RESOLVE="resolve"
else
    # Support dynamic private-network DNS on platforms like Railway (e.g. fd12::10).
    FIRST_NS=$(awk '$1 == "nameserver" && $2 != "" { print $2; exit }' /etc/resolv.conf 2>/dev/null || true)
    if [ -n "$FIRST_NS" ]; then
        case "$FIRST_NS" in
            *:*)
                BACKEND_RESOLVER_CONFIG="resolver [${FIRST_NS}] valid=5s;"
                BACKEND_RESOLVE="resolve"
                ;;
            *)
                BACKEND_RESOLVER_CONFIG="resolver ${FIRST_NS} valid=5s;"
                BACKEND_RESOLVE="resolve"
                ;;
        esac
    fi
fi
sed -e "s/__BACKEND_URL__/${ESCAPED_BACKEND_URL}/g" \
    -e "s/__BACKEND_RESOLVER_CONFIG__/${BACKEND_RESOLVER_CONFIG}/g" \
    -e "s/__CLIENT_MAX_BODY_SIZE__/${ESCAPED_CLIENT_MAX_BODY_SIZE}/g" \
    -e "s/__BACKEND_RESOLVE__/${BACKEND_RESOLVE}/g" \
    /etc/nginx/nginx.conf.template > /tmp/nginx.conf

# Generate runtime config for browser (served from /tmp so rootfs stays read-only)
escape_js_string() {
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e ':a;N;$!ba;s/\n/\\n/g'
}
RUNTIME_SENTRY_DSN=$(escape_js_string "${VITE_SENTRY_DSN:-${SENTRY_DSN:-}}")
RUNTIME_SENTRY_ENV=$(escape_js_string "${VITE_SENTRY_ENVIRONMENT:-${SENTRY_ENVIRONMENT:-}}")
RUNTIME_SENTRY_RATE=$(escape_js_string "${VITE_SENTRY_TRACES_SAMPLE_RATE:-${SENTRY_TRACES_SAMPLE_RATE:-}}")
cat > /tmp/runtime-config.js <<EOF
window.__EXCALIDASH_RUNTIME_CONFIG__ = {
  sentryDsn: "${RUNTIME_SENTRY_DSN}",
  sentryEnvironment: "${RUNTIME_SENTRY_ENV}",
  sentryTracesSampleRate: "${RUNTIME_SENTRY_RATE}"
};
EOF

# Validate the generated nginx configuration before starting
echo "Validating nginx configuration..."
if ! nginx -t -c /tmp/nginx.conf; then
    echo "ERROR: nginx configuration validation failed" >&2
    exit 1
fi

# Execute the main command (nginx)
exec "$@"
