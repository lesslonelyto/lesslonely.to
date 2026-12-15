import type { MetadataRoute } from "next"

/**
 * Prevent search engines from indexing Staging or Preview deployments
 * (including custom staging domains such as staging.lesslonely.to).
 */
export default function robots(): MetadataRoute.Robots {
  if (process.env.VERCEL_ENV !== "production") {
    return {
      rules: {
        userAgent: "*",
        disallow: "/",
      },
    }
  }

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: "/api/",
    },
  }
}
