FROM python:3.11-slim

# Set working directory
WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y \
    git \
    pandoc \
    curl \
    fontconfig \
    && rm -rf /var/lib/apt/lists/*

# Tectonic, the PDF engine: the same release the desktop app bundles (#137).
# The musl builds are static; checksums match desktop/resources/tools/linux/*/tectonic.
ARG TECTONIC_VERSION=0.15.0
ARG TARGETARCH
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) triple=x86_64-unknown-linux-musl;  sha=dfb82876f2986862996e564fa507a9e576e0c1e3bee63c2c1bd677c2543e6407 ;; \
      arm64) triple=aarch64-unknown-linux-musl; sha=1f59f9fb8eb65e8ba18658fc9016767e7d3e12488ded8b8fffa34254e51ce42c ;; \
      *) echo "No Tectonic build for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    file="tectonic-${TECTONIC_VERSION}-${triple}.tar.gz"; \
    curl -fsSL -o "/tmp/${file}" "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/${file}"; \
    echo "${sha}  /tmp/${file}" | sha256sum -c -; \
    tar -xzf "/tmp/${file}" -C /usr/local/bin tectonic; \
    rm "/tmp/${file}"; \
    tectonic --version

# Tectonic downloads the TeX packages it needs on first use. Fetch the common ones now,
# so the first PDF export doesn't wait for them (later ones still need internet access).
RUN set -eux; \
    printf '%s\n' '# Warm-up' '' 'Some *text* and $E = mc^2$.' '' '- a list' > /tmp/warm.md; \
    pandoc /tmp/warm.md --pdf-engine=tectonic -o /tmp/warm.pdf; \
    rm /tmp/warm.md /tmp/warm.pdf

# Copy requirements first for better caching
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY . .

# Create necessary directories
RUN mkdir -p /app/data /app/projects

# Expose port
EXPOSE 8000

# Run the application
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"] 