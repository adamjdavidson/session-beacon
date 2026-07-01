# hermes proxy service (activity tags)

Session Beacon's activity tags call a fast model through hermes's local
OpenAI-compatible proxy, reusing your Nous Portal credentials (no new API key).

Install (on each machine/VM where hermes runs and you want tags):

    mkdir -p ~/.config/systemd/user
    cp service/hermes-proxy.service ~/.config/systemd/user/
    systemctl --user daemon-reload
    systemctl --user enable --now hermes-proxy.service
    systemctl --user status hermes-proxy.service     # should be active

Verify:

    curl -s http://127.0.0.1:8645/v1/models -H "Authorization: Bearer beacon" | head

Tags are best-effort: on a machine without this proxy reachable, the note
falls back to the truncated prompt automatically.
