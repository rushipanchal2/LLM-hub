# Free test deploy of the hub on a Hugging Face Space (Docker, free CPU). Same pinned LiteLLM image and config as
# Cloud Run. To update the Space, upload this file, README.md and config/config.yaml (as config.yaml) to it.
FROM ghcr.io/berriai/litellm@sha256:bbd6a42197374609fba9da8ca2e4a48d96cae2c60662d94ecd4627fe3481bec3
COPY config.yaml /app/config.yaml
ENV DISABLE_ADMIN_UI=True
# Refuse to start without an admin key: LiteLLM with no master key answers anyone.
ENTRYPOINT ["/bin/sh", "-c", "if [ -z \"$LITELLM_MASTER_KEY\" ]; then echo 'Add the LITELLM_MASTER_KEY secret in the Space settings, then restart.' >&2; exit 1; fi; exec litellm --config /app/config.yaml --port 4000 --num_workers 1"]
