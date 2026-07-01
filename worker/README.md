# session-beacon Worker

Deploy:

    cd worker
    npx wrangler kv namespace create SESSIONS   # copy the printed id into wrangler.toml
    npx wrangler secret put BEACON_TOKEN        # paste the same token the beacon CLI uses
    npx wrangler deploy                          # prints the https://…workers.dev URL

Local smoke test:

    cp .dev.vars.example .dev.vars               # set BEACON_TOKEN
    npx wrangler dev                             # then curl the endpoints with the Bearer header
