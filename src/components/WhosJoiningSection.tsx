import '../styles/whos-joining.css';

interface Company {
  name: string;
  fullName: string;
  url: string;
  src: string;
}

// First desktop row from Super Office Hours 2026; edit these lists for this event.
const startups: Company[] = [
  {
    name: 'Ekei Labs',
    fullName: 'Ekei Labs',
    url: 'https://www.ekeilabs.com/',
    src: '/images/logos/startups/ekei.png',
  },
  {
    name: 'Viran',
    fullName: 'Viran',
    url: 'https://www.viran.ai/',
    src: '/images/logos/startups/viran.svg',
  },
  {
    name: 'Supasaito',
    fullName: 'Supasaito',
    url: 'https://supasaito.com/',
    src: '/images/logos/startups/supasaito.png',
  },
  {
    name: 'Morphra',
    fullName: 'Morphra',
    url: 'https://morphra.ai/',
    src: '/images/logos/startups/morphra.png',
  },
  {
    name: 'SuperIntern',
    fullName: 'SuperIntern',
    url: 'https://super-intern.com/',
    src: '/images/logos/startups/superintern.png',
  },
  {
    name: 'NextNinja',
    fullName: 'NextNinja',
    url: 'https://nextninja.net/',
    src: '/images/logos/startups/nextninja.png',
  },
  {
    name: 'EveryBaby',
    fullName: 'EveryBaby',
    url: 'https://www.every-baby.com',
    src: '/images/logos/startups/everybaby.png',
  },
  {
    name: 'Sudocut',
    fullName: 'Sudocut',
    url: 'https://www.sudocut.com',
    src: '/images/logos/startups/sudocut.png',
  },
  {
    name: 'Mirai',
    fullName: 'Mirai',
    url: 'https://mirai.inc',
    src: '/images/logos/startups/mirai.png',
  },
  {
    name: 'Packative',
    fullName: 'Packative',
    url: 'https://packative.com',
    src: '/images/logos/startups/packative.png',
  },
  {
    name: 'Modonut',
    fullName: 'Modonut',
    url: 'https://www.modonut.fun/',
    src: '/images/logos/startups/modonut.png',
  },
  {
    name: 'Govnoa',
    fullName: 'Govnoa',
    url: 'https://www.govnoa.co.jp/',
    src: '/images/logos/startups/govnoa.png',
  },
  {
    name: 'Base and Power City Corp',
    fullName: 'Base and Power City Corp',
    url: 'https://www.baseandpowercity.com/',
    src: '/images/logos/startups/baseandpower.png',
  },
  {
    name: 'SolarDuck',
    fullName: 'SolarDuck',
    url: 'https://solarduck.tech/',
    src: '/images/logos/startups/solarduck.png',
  },
  {
    name: 'Pioneerwork',
    fullName: 'Pioneerwork',
    url: 'https://www.pioneerwork.co/',
    src: '/images/logos/startups/pioneerwork.png',
  },
];

const investors: Company[] = [
  {
    name: 'Partners Fund',
    fullName: 'Partners Fund',
    url: 'https://partnersfund.vc/',
    src: '/images/logos/investors/partnersfund.png',
  },
  {
    name: 'Digital Garage',
    fullName: 'Digital Garage',
    url: 'https://www.garage.co.jp',
    src: '/images/logos/investors/dg.png',
  },
  {
    name: 'Headline Asia',
    fullName: 'Headline Asia',
    url: 'https://headline.com/funds/asia-early-fund/',
    src: '/images/logos/investors/headline.png',
  },
  {
    name: 'Anobaka',
    fullName: 'Anobaka',
    url: 'https://anobaka.jp/',
    src: '/images/logos/investors/anobaka.svg',
  },
  {
    name: 'Obsidian Software',
    fullName: 'Obsidian Software',
    url: 'https://obsidian.md/',
    src: '/images/logos/investors/obsidian.png',
  },
  {
    name: 'A-N Partners',
    fullName: 'A-N Partners',
    url: 'https://a-n.vc/',
    src: '/images/logos/investors/an2.png',
  },
  {
    name: 'Archetype Ventures',
    fullName: 'Archetype Ventures',
    url: 'https://archetype.vc/',
    src: '/images/logos/investors/archetype.png',
  },
  {
    name: 'GHOVC',
    fullName: 'Global Hands-On VC',
    url: 'https://www.ghovc.com/',
    src: '/images/logos/investors/ghovc.png',
  },
  {
    name: 'Simsan Ventures',
    fullName: 'Simsan Ventures',
    url: 'https://www.simsan.vc/',
    src: '/images/logos/investors/simsan.png',
  },
  {
    name: 'Mint',
    fullName: 'Mint',
    url: 'https://mint-vc.com/',
    src: '/images/logos/investors/mint.png',
  },
  
  {
    name: 'Artemis Ventures',
    fullName: 'Artemis Ventures',
    url: 'https://www.artemis.vc/',
    src: '/images/logos/investors/artemis.png',
  },
  {
    name: 'Golden Gate Ventures',
    fullName: 'Golden Gate Ventures',
    url: 'https://www.goldengate.vc/',
    src: '/images/logos/investors/goldengate.png',
  },
  {
    name: 'Antler Japan',
    fullName: 'Antler Japan',
    url: 'https://asia.antler.co/japan/',
    src: '/images/logos/investors/antler.png',
  },

  {
    name: 'Niu Ventures',
    fullName: 'Niu Ventures',
    url: 'https://www.niu.ventures/',
    src: '/images/logos/investors/niuventures.png',
  },
  {
    name: 'Metcap Ventures',
    fullName: 'Metcap Ventures',
    url: 'https://metacap.ventures/',
    src: '/images/logos/investors/metcap.png',
  },
  {
    name: '3P Ventures',
    fullName: '3P Ventures',
    url: 'https://www.3pventures.com/',
    src: '/images/logos/investors/3p.png',
  },
];

export function WhosJoiningSection() {
  return (
    <section id="who" className="who-section" aria-labelledby="who-title">
      <div className="site-container">
        <h2 id="who-title" className="section-title">
          Who's Joining
        </h2>
        {[
          { label: 'Startups', companies: startups },
          { label: 'Investors', companies: investors },
        ].map(({ label, companies }) => (
          <div className="who-group" key={label}>
            <h3 className="who-label">{label}</h3>
            <div className="who-grid">
              {companies.map((company) => (
                <a
                  key={company.name}
                  className="who-tile"
                  href={company.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={company.fullName}
                  aria-label={company.fullName}
                >
                  <img src={company.src} alt={company.fullName} loading="lazy" />
                </a>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
