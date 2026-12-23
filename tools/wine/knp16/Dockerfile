# Wine-Image für die 16-Bit-Originale (Klik & Play, tools/wine/knp16/knp16.sh).
# Basis: ein beliebiges Debian-/Ubuntu-Image mit Wine (i386) und Xvfb,
# getestet mit wine 6.0.3; das Wine-Präfix wird beim Bauen angelegt (ohne
# Tontreiber) und je Lauf nach /tmp kopiert.
#   docker build --build-arg WINE_BASE=<wine-image> -t knp-wine16 tools/wine/knp16
ARG WINE_BASE
FROM ${WINE_BASE}
USER root
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xdotool x11-apps x11-utils x11-xserver-utils imagemagick fonts-wine \
 && rm -rf /var/lib/apt/lists/*
# Bitmapschriften dorthin verweisen, wo dieses Wine sie sucht (siehe
# tools/wine/Dockerfile) - vor dem Anlegen des Präfixes.
RUN ln -s /usr/share/wine/fonts/*.fon /usr/share/wine/wine/
RUN mkdir -p /opt/tpl && chown 1000:1000 /opt/tpl
USER 1000:1000
RUN export HOME=/opt/tpl WINEPREFIX=/opt/tpl/wp WINEARCH=win32 WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml=" DISPLAY=:98; \
    (Xvfb :98 -screen 0 800x600x24 >/dev/null 2>&1 &) ; sleep 1; wineboot -i; wineserver -w; \
    wine reg add 'HKCU\Software\Wine\Drivers' /v Audio /d '' /f; wineserver -w
