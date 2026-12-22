# Wine-Image mit Tonmessung für tools/wine/ton/ton.sh: das Basis-Image
# (knp-wine für 32-Bit-Programme, knp-wine16 für Klik & Play) plus ein
# PulseAudio-Dienst, der im Container als Nutzer läuft und nur eine
# Null-Senke hat – kein Tongerät, nichts ist zu hören; die Senke läuft in
# Echtzeit und lässt sich mitschneiden.
#   docker build --build-arg WINE_BASE=knp-wine   -t knp-ton   tools/wine/ton
#   docker build --build-arg WINE_BASE=knp-wine16 -t knp-ton16 tools/wine/ton
ARG WINE_BASE
FROM ${WINE_BASE}
USER root
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      pulseaudio pulseaudio-utils \
 && rm -rf /var/lib/apt/lists/*
