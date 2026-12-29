import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@orchestai/shared'],
  eslint: { ignoreDuringBuilds: true },
  poweredByHeader: false,
};

export default nextConfig;
