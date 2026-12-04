import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    '/api/image-layer-decomposition': [
      './scripts/audit-layer-pricing.mjs', './scripts/comfly-layer-price-evidence.mjs',
      './scripts/comfly-pricing-state.mjs', './scripts/audit-gateway-image-pricing.py',
    ],
  },
  async redirects() {
    return [
      {
        source: '/lovart',
        destination: '/',
        permanent: true,
      },
      {
        source: '/lovart/canvas',
        destination: '/canvas',
        permanent: true,
      },
      {
        source: '/lovart/projects',
        destination: '/projects',
        permanent: true,
      },
      {
        source: '/lovart/user',
        destination: '/user',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
