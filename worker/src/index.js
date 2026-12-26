const ALLOWED_HOST = 'hooks.swr.de';
const ALLOWED_ORIGIN = 'https://vltir.github.io';

export default {
    async fetch(request, env, ctx) {
        const origin = request.headers.get('Origin') || '';
        const isAllowedOrigin = origin === ALLOWED_ORIGIN;

        if (request.method === 'OPTIONS') {
            if (!isAllowedOrigin) return new Response(null, { status: 403 });
            return new Response(null, {
                status: 204,
                headers: {
                    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
                    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
                    'Access-Control-Allow-Headers': 'Range',
                    'Vary': 'Origin',
                },
            });
        }

        const url = new URL(request.url);
        const target = url.searchParams.get('url');
        if (!target) return new Response('Missing url', { status: 400 });

        let parsed;
        try {
            parsed = new URL(target);
        } catch {
            return new Response('Invalid url', { status: 400 });
        }

        if (parsed.protocol !== 'https:' || parsed.hostname !== ALLOWED_HOST) {
            return new Response('Forbidden target', { status: 403 });
        }

        const cache = caches.default;
        const cacheKey = new Request(parsed.toString(), { method: 'GET' });
        let upstream = await cache.match(cacheKey);

        if (!upstream) {
            upstream = await fetch(parsed.toString(), {
                headers: { 'User-Agent': 'SWR1-Rewind/1.0' },
            });
            if (upstream.ok) {
                const cached = new Response(upstream.body, upstream);
                cached.headers.set('Cache-Control', 'public, max-age=86400');
                ctx.waitUntil(cache.put(cacheKey, cached.clone()));
                upstream = cached;
            }
        }

        const headers = new Headers(upstream.headers);
        if (isAllowedOrigin) {
            headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
        }
        headers.set('Vary', 'Origin');

        return new Response(upstream.body, { status: upstream.status, headers });
    },
};