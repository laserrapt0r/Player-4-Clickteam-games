# Abgeleitetes Wine-Image für den Vergleich Original <-> Player
# (tools/wine/original.sh). Basis: ein beliebiges Debian-/Ubuntu-Image mit
# Wine (i386) und Xvfb, getestet mit wine 6.0.3.
#   docker build --build-arg WINE_BASE=<wine-image> -t knp-wine tools/wine
# fonts-wine bringt Wines Nachbau der Windows-Bitmapschriften mit (System
# u. a.); ohne ihn ersetzt Wine die Systemschrift durch eine gestreckte Arial.
ARG WINE_BASE
FROM ${WINE_BASE}
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xdotool x11-utils x11-apps imagemagick fonts-wine \
 && rm -rf /var/lib/apt/lists/*
