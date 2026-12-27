/** A school's main campus mailing address, in schema.org `PostalAddress` fields. */
export interface CampusAddress {
  streetAddress: string;
  addressLocality: string;
  /** The province or state's two-letter code. */
  addressRegion: string;
  postalCode: string;
  /** ISO 3166-1 alpha-2; it also picks the currency an event's price is in. */
  addressCountry: "CA" | "US";
}

/**
 * Each school's main campus mailing address, as the school's own website gives
 * it (checked 2026-12-09; SOURCE beside each). An event's structured data puts
 * an event on campus at it when the event names no street address of its own
 * (`buildEventStructuredData`). A school that publishes only a city gives its
 * central administration building's address instead.
 */
const CAMPUS_ADDRESSES: Readonly<Record<string, CampusAddress>> = {
  // SOURCE: https://www.baruch.cuny.edu/ (site footer)
  baruch: { streetAddress: "55 Lexington Avenue", addressLocality: "New York", addressRegion: "NY", postalCode: "10010", addressCountry: "US" },
  // SOURCE: https://chancellor.berkeley.edu/ ("200 California Hall # 1500, Berkeley, CA 94720-1500")
  berkeley: { streetAddress: "200 California Hall", addressLocality: "Berkeley", addressRegion: "CA", postalCode: "94720", addressCountry: "US" },
  // SOURCE: https://brocku.ca/contact/
  brocku: { streetAddress: "1812 Sir Isaac Brock Way", addressLocality: "St. Catharines", addressRegion: "ON", postalCode: "L2S 3A1", addressCountry: "CA" },
  // SOURCE: https://carleton.ca/
  carleton: { streetAddress: "1125 Colonel By Drive", addressLocality: "Ottawa", addressRegion: "ON", postalCode: "K1S 5B6", addressCountry: "CA" },
  // SOURCE: https://directory.columbia.edu/people/ (Morningside Campus)
  columbia: { streetAddress: "2960 Broadway", addressLocality: "New York", addressRegion: "NY", postalCode: "10027", addressCountry: "US" },
  // SOURCE: https://www.concordia.ca/contact.html (Sir George Williams Campus)
  concordia: { streetAddress: "1455 De Maisonneuve Blvd. W.", addressLocality: "Montreal", addressRegion: "QC", postalCode: "H3G 1M8", addressCountry: "CA" },
  // SOURCE: https://www.cornell.edu/contact/ (Martin Y. Tang Welcome Center)
  cornell: { streetAddress: "616 Thurston Ave.", addressLocality: "Ithaca", addressRegion: "NY", postalCode: "14853", addressCountry: "US" },
  // SOURCE: https://www.fullerton.edu/
  csuf: { streetAddress: "800 N. State College Blvd.", addressLocality: "Fullerton", addressRegion: "CA", postalCode: "92831", addressCountry: "US" },
  // SOURCE: https://www.csulb.edu/ (site footer)
  csulb: { streetAddress: "1250 Bellflower Boulevard", addressLocality: "Long Beach", addressRegion: "CA", postalCode: "90840", addressCountry: "US" },
  // SOURCE: https://www.csun.edu/ (site footer)
  csun: { streetAddress: "18111 Nordhoff Street", addressLocality: "Northridge", addressRegion: "CA", postalCode: "91330", addressCountry: "US" },
  // SOURCE: https://www.dal.ca/about/leadership-governance/our-leadership/president/contact-us.html (Henry Hicks Building, formerly 6299 South St.)
  dalhousie: { streetAddress: "6283 Alumni Crescent", addressLocality: "Halifax", addressRegion: "NS", postalCode: "B3H 4R2", addressCountry: "CA" },
  // SOURCE: https://www.fiu.edu/about/contact-us/ (Modesto A. Maidique Campus)
  fiu: { streetAddress: "11200 SW 8th Street", addressLocality: "Miami", addressRegion: "FL", postalCode: "33199", addressCountry: "US" },
  // SOURCE: https://www.usg.edu/institutions/georgia-state-university/ (city and ZIP code; the street is from web search listings and the US Census geocoder, since gsu.edu is closed to robots)
  georgiastate: { streetAddress: "33 Gilmer Street SE", addressLocality: "Atlanta", addressRegion: "GA", postalCode: "30303", addressCountry: "US" },
  // SOURCE: https://www.gmu.edu/admissions-aid/contact-us (site footer)
  gmu: { streetAddress: "4400 University Drive", addressLocality: "Fairfax", addressRegion: "VA", postalCode: "22030", addressCountry: "US" },
  // SOURCE: https://www.uoguelph.ca/admission/undergraduate/contact
  guelph: { streetAddress: "50 Stone Road East", addressLocality: "Guelph", addressRegion: "ON", postalCode: "N1G 2W1", addressCountry: "CA" },
  // SOURCE: https://www.uh.edu/class/english/about/contact/index.php (uh.edu's own footer gives only "Houston, Texas 77204")
  houston: { streetAddress: "4800 Calhoun Rd.", addressLocality: "Houston", addressRegion: "TX", postalCode: "77204", addressCountry: "US" },
  // SOURCE: https://hunter.cuny.edu/ (site footer)
  hunter: { streetAddress: "695 Park Avenue", addressLocality: "New York", addressRegion: "NY", postalCode: "10065", addressCountry: "US" },
  // SOURCE: https://www.kennesaw.edu/ (site footer, Kennesaw Campus)
  kennesaw: { streetAddress: "1000 Chastain Road", addressLocality: "Kennesaw", addressRegion: "GA", postalCode: "30144", addressCountry: "US" },
  // SOURCE: https://www.mcgill.ca/
  mcgill: { streetAddress: "845 Sherbrooke Street West", addressLocality: "Montréal", addressRegion: "QC", postalCode: "H3A 0G4", addressCountry: "CA" },
  // SOURCE: https://future.mcmaster.ca/contact-us/
  mcmaster: { streetAddress: "1280 Main Street West", addressLocality: "Hamilton", addressRegion: "ON", postalCode: "L8S 4L8", addressCountry: "CA" },
  // SOURCE: https://www.mit.edu/contact/
  mit: { streetAddress: "77 Massachusetts Avenue", addressLocality: "Cambridge", addressRegion: "MA", postalCode: "02139", addressCountry: "US" },
  // SOURCE: https://www.mun.ca/president/contact-the-presidents-office/ (St. John's campus)
  mun: { streetAddress: "230 Elizabeth Avenue", addressLocality: "St. John's", addressRegion: "NL", postalCode: "A1C 5S7", addressCountry: "CA" },
  // SOURCE: https://bulletins.nyu.edu/nyu/about/locations-facilities/ (Washington Square Campus)
  nyu: { streetAddress: "70 Washington Square South", addressLocality: "New York", addressRegion: "NY", postalCode: "10012", addressCountry: "US" },
  // SOURCE: https://www.ocadu.ca/
  ocadu: { streetAddress: "100 McCaul Street", addressLocality: "Toronto", addressRegion: "ON", postalCode: "M5T 1W1", addressCountry: "CA" },
  // SOURCE: https://ontariotechu.ca/
  ontariotech: { streetAddress: "2000 Simcoe Street North", addressLocality: "Oshawa", addressRegion: "ON", postalCode: "L1G 0C5", addressCountry: "CA" },
  // SOURCE: https://www.uottawa.ca/en/contact (Tabaret Hall)
  ottawa: { streetAddress: "550 Cumberland Street", addressLocality: "Ottawa", addressRegion: "ON", postalCode: "K1N 6N5", addressCountry: "CA" },
  // SOURCE: https://www.queensu.ca/contacts (Kingston Campus)
  queensu: { streetAddress: "99 University Avenue", addressLocality: "Kingston", addressRegion: "ON", postalCode: "K7L 3N6", addressCountry: "CA" },
  // SOURCE: https://www.rutgers.edu/ (the page's own organization data)
  rutgers: { streetAddress: "57 US Highway 1", addressLocality: "New Brunswick", addressRegion: "NJ", postalCode: "08901-8554", addressCountry: "US" },
  // SOURCE: https://brand.sdsu.edu/ (site footer)
  sdsu: { streetAddress: "5500 Campanile Drive", addressLocality: "San Diego", addressRegion: "CA", postalCode: "92182", addressCountry: "US" },
  // SOURCE: https://www.sfu.ca/contact/burnaby.html (Burnaby Mountain Campus)
  sfu: { streetAddress: "8888 University Drive", addressLocality: "Burnaby", addressRegion: "BC", postalCode: "V5A 1S6", addressCountry: "CA" },
  // SOURCE: https://www.sjsu.edu/ (site footer, "One Washington Square")
  sjsu: { streetAddress: "1 Washington Square", addressLocality: "San José", addressRegion: "CA", postalCode: "95192", addressCountry: "US" },
  // SOURCE: https://www.temple.edu/ (site footer)
  temple: { streetAddress: "1801 N. Broad Street", addressLocality: "Philadelphia", addressRegion: "PA", postalCode: "19122", addressCountry: "US" },
  // SOURCE: https://www.torontomu.ca/
  tmu: { streetAddress: "350 Victoria Street", addressLocality: "Toronto", addressRegion: "ON", postalCode: "M5B 2K3", addressCountry: "CA" },
  // SOURCE: https://www.ualberta.ca/en/about/contact.html (North Campus)
  ualberta: { streetAddress: "116 St and 85 Ave", addressLocality: "Edmonton", addressRegion: "AB", postalCode: "T6G 2R3", addressCountry: "CA" },
  // SOURCE: https://www.ubc.ca/about/contact.html (Vancouver campus)
  ubc: { streetAddress: "6200 University Blvd", addressLocality: "Vancouver", addressRegion: "BC", postalCode: "V6T 1Z4", addressCountry: "CA" },
  // SOURCE: https://www.ucalgary.ca/
  ucalgary: { streetAddress: "2500 University Drive NW", addressLocality: "Calgary", addressRegion: "AB", postalCode: "T2N 1N4", addressCountry: "CA" },
  // SOURCE: https://www.ucf.edu/ (site footer)
  ucf: { streetAddress: "4000 Central Florida Blvd.", addressLocality: "Orlando", addressRegion: "FL", postalCode: "32816", addressCountry: "US" },
  // SOURCE: https://www.umontreal.ca/
  udem: { streetAddress: "2900, boul. Édouard-Montpetit", addressLocality: "Montréal", addressRegion: "QC", postalCode: "H3T 1J4", addressCountry: "CA" },
  // SOURCE: https://www.uic.edu/ (site footer)
  uic: { streetAddress: "1200 West Harrison Street", addressLocality: "Chicago", addressRegion: "IL", postalCode: "60607", addressCountry: "US" },
  // SOURCE: https://www.ulaval.ca/
  ulaval: { streetAddress: "2325, rue de l'Université", addressLocality: "Québec", addressRegion: "QC", postalCode: "G1V 0A6", addressCountry: "CA" },
  // SOURCE: https://umanitoba.ca/about-um/president (Fort Garry campus)
  umanitoba: { streetAddress: "66 Chancellors Circle", addressLocality: "Winnipeg", addressRegion: "MB", postalCode: "R3T 2N2", addressCountry: "CA" },
  // SOURCE: https://umich.edu/contact/ (site footer)
  umich: { streetAddress: "1109 Geddes Ave.", addressLocality: "Ann Arbor", addressRegion: "MI", postalCode: "48109-1079", addressCountry: "US" },
  // SOURCE: https://www.unlv.edu/ (site footer)
  unlv: { streetAddress: "4505 S. Maryland Parkway", addressLocality: "Las Vegas", addressRegion: "NV", postalCode: "89154", addressCountry: "US" },
  // SOURCE: https://president.upenn.edu/ ("1 College Hall, Rm 100, Philadelphia, PA 19104-6380"); upenn.edu/about/contact gives only "Philadelphia, PA 19104"
  upenn: { streetAddress: "1 College Hall", addressLocality: "Philadelphia", addressRegion: "PA", postalCode: "19104", addressCountry: "US" },
  // SOURCE: https://plancampus.uqam.ca/ (Pavillon Judith-Jasmin)
  uqam: { streetAddress: "405, rue Sainte-Catherine Est", addressLocality: "Montréal", addressRegion: "QC", postalCode: "H2L 2C4", addressCountry: "CA" },
  // SOURCE: https://www.usask.ca/contact/
  usask: { streetAddress: "105 Administration Place", addressLocality: "Saskatoon", addressRegion: "SK", postalCode: "S7N 5A2", addressCountry: "CA" },
  // SOURCE: https://www.uta.edu/ (site footer)
  uta: { streetAddress: "701 S. Nedderman Drive", addressLocality: "Arlington", addressRegion: "TX", postalCode: "76019", addressCountry: "US" },
  // SOURCE: https://www.utm.utoronto.ca/
  utm: { streetAddress: "3359 Mississauga Road", addressLocality: "Mississauga", addressRegion: "ON", postalCode: "L5L 1C6", addressCountry: "CA" },
  // SOURCE: https://campusrec.utsa.edu/club-sports/ (site footer)
  utsa: { streetAddress: "1 UTSA Circle", addressLocality: "San Antonio", addressRegion: "TX", postalCode: "78249", addressCountry: "US" },
  // SOURCE: https://www.utsc.utoronto.ca/home/
  utsc: { streetAddress: "1265 Military Trail", addressLocality: "Toronto", addressRegion: "ON", postalCode: "M1C 1A4", addressCountry: "CA" },
  // SOURCE: https://www.utoronto.ca/contacts
  utsg: { streetAddress: "27 King's College Circle", addressLocality: "Toronto", addressRegion: "ON", postalCode: "M5S 1A1", addressCountry: "CA" },
  // SOURCE: https://uwaterloo.ca/
  uwaterloo: { streetAddress: "200 University Avenue West", addressLocality: "Waterloo", addressRegion: "ON", postalCode: "N2L 3G1", addressCountry: "CA" },
  // SOURCE: https://www.uwindsor.ca/contact
  uwindsor: { streetAddress: "401 Sunset Avenue", addressLocality: "Windsor", addressRegion: "ON", postalCode: "N9B 3P4", addressCountry: "CA" },
  // SOURCE: https://www.uwo.ca/
  uwo: { streetAddress: "1151 Richmond Street", addressLocality: "London", addressRegion: "ON", postalCode: "N6A 3K7", addressCountry: "CA" },
  // SOURCE: https://www.wlu.ca/about/contacts/index.html (Waterloo campus)
  wlu: { streetAddress: "75 University Avenue West", addressLocality: "Waterloo", addressRegion: "ON", postalCode: "N2L 3C5", addressCountry: "CA" },
  // SOURCE: https://www.yorku.ca/about/contact/ (Keele Campus)
  yorku: { streetAddress: "4700 Keele Street", addressLocality: "Toronto", addressRegion: "ON", postalCode: "M3J 1P3", addressCountry: "CA" },
};

/** `school`'s main campus address, or null for a school without one (the hidden test school). */
export function campusAddress(school: string): CampusAddress | null {
  return CAMPUS_ADDRESSES[school] ?? null;
}
