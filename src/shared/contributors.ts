export interface ContributorInfo {
  login: string
  role: string
  url: string
}

export const REPO_URL = 'https://github.com/yelle233/MoonBeam'
export const RELEASES_URL = 'https://github.com/yelle233/MoonBeam/releases'
export const ISSUES_URL = 'https://github.com/yelle233/MoonBeam/issues'
export const CONTRIBUTORS_URL = 'https://github.com/yelle233/MoonBeam/graphs/contributors'
export const LICENSE_URL = 'https://github.com/yelle233/MoonBeam/blob/main/LICENSE'

export const CORE_CONTRIBUTORS: ContributorInfo[] = [
  {
    login: 'yelle233',
    role: '发起与主要维护',
    url: 'https://github.com/yelle233'
  },
  {
    login: 'llLeo306',
    role: '核心功能与桌面端开发',
    url: 'https://github.com/llLeo306'
  },
  {
    login: 'BandieraRosa',
    role: '功能与体验优化',
    url: 'https://github.com/BandieraRosa'
  },
  {
    login: 'mikemikimike',
    role: '工程与打包发布',
    url: 'https://github.com/mikemikimike'
  }
]
