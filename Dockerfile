# Use latest Node.js LTS Alpine image
FROM node:22-alpine

# Set working directory
WORKDIR /app

# Install pnpm globally
RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy package files first for caching
COPY package.json pnpm-lock.yaml ./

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
