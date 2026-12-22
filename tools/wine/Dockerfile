# Abgeleitetes Wine-Image für den Vergleich Original <-> Player
# (tools/wine/original.sh). Basis: ein beliebiges Debian-/Ubuntu-Image mit
# Wine (i386) und Xvfb, getestet mit wine 6.0.3.
#   docker build --build-arg WINE_BASE=<wine-image> -t knp-wine tools/wine
ARG WINE_BASE
FROM ${WINE_BASE}
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xdotool x11-utils x11-apps imagemagick \
 && rm -rf /var/lib/apt/lists/*
