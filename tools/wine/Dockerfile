# Abgeleitetes Wine-Image für den Vergleich Original <-> Player
# (tools/wine/original.sh). Basis: ein beliebiges Debian-/Ubuntu-Image mit
# Wine (i386) und Xvfb, getestet mit wine 6.0.3.
#   docker build --build-arg WINE_BASE=<wine-image> -t knp-wine tools/wine
# fonts-wine bringt Wines Nachbau der Windows-Bitmapschriften mit (System,
# MS Sans Serif, Small Fonts, Courier, Fixedsys); ohne ihn ersetzt Wine sie
# durch Arial. Das Paket legt sie nach /usr/share/wine/fonts, dieses Wine
# sucht aber in /usr/share/wine/wine (WINEDEBUG=+font: load_directory_fonts)
# - deshalb die Verweise.
ARG WINE_BASE
FROM ${WINE_BASE}
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xdotool x11-utils x11-apps imagemagick fonts-wine \
 && rm -rf /var/lib/apt/lists/*
RUN ln -s /usr/share/wine/fonts/*.fon /usr/share/wine/wine/
