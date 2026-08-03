# Use latest Node.js LTS Alpine image
FROM node:22-alpine

# Set working directory
WORKDIR /app

# Install pnpm globally
RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy package files first for caching.
# pnpm-workspace.yaml carries the allowBuilds decisions and .npmrc the engine/telemetry
# settings — without them `pnpm install` fails with ERR_PNPM_IGNORED_BUILDS.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy rest of the app
COPY . .

# Build the app 
RUN pnpm build

# Expose port
EXPOSE 3333

# Start the app
# CMD ["node", "dist/main"]
CMD ["pnpm", "start"]
