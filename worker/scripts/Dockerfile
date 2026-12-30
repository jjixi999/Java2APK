# Build from the project root:  docker build -f worker/scripts/Dockerfile -t java2apk-builder .
# NOT YET TESTED: written without access to Docker or Google's SDK download server.
FROM eclipse-temurin:17-jdk-jammy
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip ca-certificates \
 && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
ENV ANDROID_HOME=/opt/android
# Current file name is listed at https://developer.android.com/studio#command-line-tools-only
ARG CMDLINE_TOOLS_ZIP=commandlinetools-linux-11076708_latest.zip
RUN mkdir -p $ANDROID_HOME/cmdline-tools \
 && curl -fsSL -o /tmp/c.zip https://dl.google.com/android/repository/$CMDLINE_TOOLS_ZIP \
 && unzip -q /tmp/c.zip -d $ANDROID_HOME/cmdline-tools && mv $ANDROID_HOME/cmdline-tools/cmdline-tools $ANDROID_HOME/cmdline-tools/latest \
 && yes | $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --licenses >/dev/null \
 && $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager "platforms;android-35" "build-tools;35.0.0"
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY backend/services/zip.js backend/services/zip.js
COPY worker/compiler worker/compiler
# Gradle projects additionally need Gradle installed here and a pre-filled offline
# dependency cache, because builds run with --network none. See README.
USER 1000:1000
