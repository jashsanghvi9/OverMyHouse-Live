'use strict';
/* Human-readable airline and aircraft model names from ICAO/IATA callsigns and ICAO type codes. */
(function (root) {
  const AIRLINES_ICAO = {
    // Major U.S. & North American carriers
    AAL: 'American Airlines', UAL: 'United Airlines', DAL: 'Delta Air Lines', SWA: 'Southwest Airlines',
    NKS: 'Spirit Airlines', FFT: 'Frontier Airlines', JBU: 'JetBlue', ASA: 'Alaska Airlines',
    HAL: 'Hawaiian Airlines', AAY: 'Allegiant Air', SCX: 'Sun Country', MXY: 'Breeze Airways',
    VXP: 'Avelo Airlines', ACA: 'Air Canada', ROU: 'Air Canada Rouge', WJA: 'WestJet',
    POE: 'Porter Airlines', TSC: 'Air Transat', AMX: 'Aeromexico', SLI: 'Aeromexico Connect',
    VOI: 'Volaris', VIV: 'Viva Aerobus',
    // U.S. regionals (heavy DFW / DAL traffic)
    ENY: 'Envoy Air', SKW: 'SkyWest', RPA: 'Republic Airways', JIA: 'PSA Airlines',
    PDT: 'Piedmont Airlines', ASH: 'Mesa Airlines', EDV: 'Endeavor Air', QXE: 'Horizon Air',
    GJS: 'GoJet Airlines', AWI: 'Air Wisconsin', UCA: 'CommuteAir', ASQ: 'ExpressJet',
    LOF: 'Trans States', KAP: 'Cape Air', BTA: 'ExpressJet', CJT: 'Cargojet',
    // Cargo & express
    FDX: 'FedEx Express', UPS: 'UPS Airlines', GTI: 'Atlas Air', ABX: 'ABX Air',
    ATN: 'Air Transport Intl', CKS: 'Kalitta Air', PAC: 'Polar Air Cargo', CLX: 'Cargolux',
    GEC: 'Lufthansa Cargo', NCA: 'Nippon Cargo', BOX: 'AeroLogic',
    // International carriers serving DFW & major global airlines
    UAE: 'Emirates', QTR: 'Qatar Airways', ETD: 'Etihad Airways', THY: 'Turkish Airlines',
    BAW: 'British Airways', VIR: 'Virgin Atlantic', DLH: 'Lufthansa', AFR: 'Air France',
    KLM: 'KLM', IBE: 'Iberia', EIN: 'Aer Lingus', SWR: 'SWISS', AUA: 'Austrian Airlines',
    SAS: 'SAS', FIN: 'Finnair', TAP: 'TAP Air Portugal', VLG: 'Vueling', RYR: 'Ryanair',
    EZY: 'easyJet', ITY: 'ITA Airways', LOT: 'LOT Polish', EWG: 'Eurowings',
    JAL: 'Japan Airlines', ANA: 'All Nippon Airways', KAL: 'Korean Air', AAR: 'Asiana Airlines',
    CPA: 'Cathay Pacific', SIA: 'Singapore Airlines', QFA: 'Qantas', ANZ: 'Air New Zealand',
    EVA: 'EVA Air', CAL: 'China Airlines', CCA: 'Air China', CES: 'China Eastern',
    CSN: 'China Southern', AIC: 'Air India', PAL: 'Philippine Airlines', THA: 'Thai Airways',
    AVA: 'Avianca', CMP: 'Copa Airlines', LAN: 'LATAM', TAM: 'LATAM Brasil', ARG: 'Aerolineas Argentinas',
    ETH: 'Ethiopian Airlines', SVA: 'Saudia', MSR: 'EgyptAir', RAM: 'Royal Air Maroc',
    FJI: 'Fiji Airways', ICE: 'Icelandair',
    // Fractional / charter / business aviation (frequent at ADS, TKI, DTO, DAL)
    EJA: 'NetJets', EJM: 'Executive Jet Mgmt', LXJ: 'Flexjet', XOJ: 'VistaJet',
    VJA: 'VistaJet', TWY: 'Solairus Aviation', JTL: 'Jet Linx', WUP: 'Wheels Up',
    DPJ: 'Wheels Up', FLX: 'Flight Options', NJE: 'NetJets Europe', PJI: 'Private Jet',
    KOW: 'Baker Aviation', VTE: 'Contour Aviation', JSX: 'JSX',
    // Lifeflight / government / military
    MED: 'Medevac', LN: 'Air Ambulance', RCH: 'US Air Force (AMC)', CNV: 'US Navy',
    PAT: 'US Army', SAM: 'USAF Special Air Mission',
  };

  const AIRLINES_IATA = {
    AA: 'American Airlines', UA: 'United Airlines', DL: 'Delta Air Lines', WN: 'Southwest Airlines',
    NK: 'Spirit Airlines', F9: 'Frontier Airlines', B6: 'JetBlue', AS: 'Alaska Airlines',
    HA: 'Hawaiian Airlines', G4: 'Allegiant Air', SY: 'Sun Country', MX: 'Breeze Airways',
    XP: 'Avelo Airlines', AC: 'Air Canada', WS: 'WestJet', AM: 'Aeromexico', Y4: 'Volaris',
    VB: 'Viva Aerobus', EK: 'Emirates', QR: 'Qatar Airways', EY: 'Etihad Airways',
    TK: 'Turkish Airlines', BA: 'British Airways', VS: 'Virgin Atlantic', LH: 'Lufthansa',
    AF: 'Air France', KL: 'KLM', IB: 'Iberia', EI: 'Aer Lingus', LX: 'SWISS', OS: 'Austrian Airlines',
    SK: 'SAS', AY: 'Finnair', TP: 'TAP Air Portugal', JL: 'Japan Airlines', NH: 'All Nippon Airways',
    KE: 'Korean Air', OZ: 'Asiana Airlines', CX: 'Cathay Pacific', SQ: 'Singapore Airlines',
    QF: 'Qantas', NZ: 'Air New Zealand', BR: 'EVA Air', CI: 'China Airlines', AI: 'Air India',
    AV: 'Avianca', CM: 'Copa Airlines', LA: 'LATAM', ET: 'Ethiopian Airlines', FJ: 'Fiji Airways',
    FI: 'Icelandair', FX: 'FedEx Express', '5X': 'UPS Airlines',
    MQ: 'Envoy Air', OO: 'SkyWest', YX: 'Republic Airways', OH: 'PSA Airlines',
    PT: 'Piedmont Airlines', YV: 'Mesa Airlines', '9E': 'Endeavor Air', QX: 'Horizon Air',
  };

  const MODELS = {
    // Boeing narrowbody & widebody
    B712: 'Boeing 717-200', B733: 'Boeing 737-300', B734: 'Boeing 737-400', B735: 'Boeing 737-500',
    B736: 'Boeing 737-600', B737: 'Boeing 737-700', B738: 'Boeing 737-800', B739: 'Boeing 737-900',
    B37M: 'Boeing 737 MAX 7', B38M: 'Boeing 737 MAX 8', B39M: 'Boeing 737 MAX 9', B3XM: 'Boeing 737 MAX 10',
    B744: 'Boeing 747-400', B748: 'Boeing 747-8', B752: 'Boeing 757-200', B753: 'Boeing 757-300',
    B762: 'Boeing 767-200', B763: 'Boeing 767-300', B764: 'Boeing 767-400',
    B772: 'Boeing 777-200', B77L: 'Boeing 777-200LR / F', B773: 'Boeing 777-300', B77W: 'Boeing 777-300ER',
    B788: 'Boeing 787-8 Dreamliner', B789: 'Boeing 787-9 Dreamliner', B78X: 'Boeing 787-10 Dreamliner',
    MD11: 'McDonnell Douglas MD-11', MD82: 'MD-82', MD83: 'MD-83', MD88: 'MD-88', DC10: 'DC-10',
    // Airbus
    BCS1: 'Airbus A220-100', BCS3: 'Airbus A220-300',
    A318: 'Airbus A318', A319: 'Airbus A319', A19N: 'Airbus A319neo',
    A320: 'Airbus A320', A20N: 'Airbus A320neo', A321: 'Airbus A321', A21N: 'Airbus A321neo',
    A306: 'Airbus A300-600', A310: 'Airbus A310',
    A332: 'Airbus A330-200', A333: 'Airbus A330-300', A338: 'Airbus A330-800neo', A339: 'Airbus A330-900neo',
    A343: 'Airbus A340-300', A346: 'Airbus A340-600',
    A359: 'Airbus A350-900', A35K: 'Airbus A350-1000', A388: 'Airbus A380-800',
    // Regionals
    E135: 'Embraer ERJ-135', E145: 'Embraer ERJ-145', E170: 'Embraer E170',
    E75S: 'Embraer E175', E75L: 'Embraer E175', E190: 'Embraer E190', E195: 'Embraer E195',
    E290: 'Embraer E190-E2', E295: 'Embraer E195-E2',
    CRJ2: 'Bombardier CRJ-200', CRJ7: 'Bombardier CRJ-700', CRJ9: 'Bombardier CRJ-900', CRJX: 'Bombardier CRJ-1000',
    DH8A: 'Dash 8-100', DH8B: 'Dash 8-200', DH8C: 'Dash 8-300', DH8D: 'Dash 8 Q400',
    AT45: 'ATR 42', AT72: 'ATR 72', AT76: 'ATR 72-600',
    // Business jets
    C25A: 'Cessna Citation CJ2', C25B: 'Cessna Citation CJ3', C25C: 'Cessna Citation CJ4', C25M: 'Cessna Citation M2',
    C500: 'Cessna Citation I', C501: 'Cessna Citation I/SP', C510: 'Cessna Citation Mustang',
    C525: 'Cessna CitationJet', C550: 'Cessna Citation II', C560: 'Cessna Citation V',
    C56X: 'Cessna Citation Excel', C650: 'Cessna Citation III/VII', C680: 'Cessna Citation Sovereign',
    C68A: 'Cessna Citation Latitude', C700: 'Cessna Citation Longitude', C750: 'Cessna Citation X',
    CL30: 'Bombardier Challenger 300', CL35: 'Bombardier Challenger 350', CL60: 'Bombardier Challenger 600',
    GLEX: 'Bombardier Global Express', GL5T: 'Bombardier Global 5000', GL7T: 'Bombardier Global 7500',
    GLF2: 'Gulfstream II', GLF3: 'Gulfstream III', GLF4: 'Gulfstream IV', GLF5: 'Gulfstream V',
    GLF6: 'Gulfstream G650', G150: 'Gulfstream G150', G280: 'Gulfstream G280', GA5C: 'Gulfstream G500', GA6C: 'Gulfstream G600',
    E50P: 'Embraer Phenom 100', E55P: 'Embraer Phenom 300', E545: 'Embraer Legacy 450', E550: 'Embraer Praetor 600',
    LJ31: 'Learjet 31', LJ35: 'Learjet 35', LJ40: 'Learjet 40', LJ45: 'Learjet 45', LJ60: 'Learjet 60', LJ75: 'Learjet 75',
    H25B: 'Hawker 800', H25C: 'Hawker 1000', HA4T: 'Hawker 4000', BE40: 'Beechjet 400', PRM1: 'Premier I',
    FA10: 'Dassault Falcon 10', FA20: 'Dassault Falcon 20', FA50: 'Dassault Falcon 50',
    FA7X: 'Dassault Falcon 7X', FA8X: 'Dassault Falcon 8X', F900: 'Dassault Falcon 900', F2TH: 'Dassault Falcon 2000',
    HDJT: 'HondaJet', SF50: 'Cirrus Vision Jet', PC24: 'Pilatus PC-24', EA50: 'Eclipse 500',
    // General aviation & turboprops (common around T31, TKI, ADS, DTO, 52F)
    C150: 'Cessna 150', C152: 'Cessna 152', C162: 'Cessna 162 Skycatcher',
    C170: 'Cessna 170', C172: 'Cessna 172 Skyhawk', C177: 'Cessna 177 Cardinal',
    C180: 'Cessna 180', C182: 'Cessna 182 Skylane', C185: 'Cessna 185 Skywagon',
    C206: 'Cessna 206 Stationair', C208: 'Cessna 208 Caravan', C210: 'Cessna 210 Centurion',
    C310: 'Cessna 310', C340: 'Cessna 340', C402: 'Cessna 402', C414: 'Cessna 414', C421: 'Cessna 421', C441: 'Cessna Conquest II',
    SR20: 'Cirrus SR20', SR22: 'Cirrus SR22', S22T: 'Cirrus SR22T',
    P28A: 'Piper Cherokee / Archer', P28B: 'Piper Dakota', P28R: 'Piper Arrow', P28T: 'Piper Turbo Arrow',
    PA28: 'Piper PA-28', PA32: 'Piper Saratoga', P32R: 'Piper Lance / Saratoga', PA34: 'Piper Seneca',
    PA44: 'Piper Seminole', PA46: 'Piper Malibu / M-Class', P46T: 'Piper Meridian / M500', PA18: 'Piper Super Cub',
    BE23: 'Beechcraft Musketeer', BE33: 'Beechcraft Debonair', BE35: 'Beechcraft Bonanza', BE36: 'Beechcraft Bonanza',
    BE55: 'Beechcraft Baron 55', BE58: 'Beechcraft Baron 58', BE76: 'Beechcraft Duchess',
    BE9L: 'King Air 90', BE20: 'King Air 200', B350: 'King Air 350',
    PC12: 'Pilatus PC-12', TBM7: 'Daher TBM 700', TBM8: 'Daher TBM 850', TBM9: 'Daher TBM 900',
    DA20: 'Diamond DA20', DA40: 'Diamond DA40', DA42: 'Diamond DA42', DA62: 'Diamond DA62',
    M20P: 'Mooney M20', M20T: 'Mooney M20 Turbo',
    RV4: "Van's RV-4", RV6: "Van's RV-6", RV7: "Van's RV-7", RV8: "Van's RV-8", RV10: "Van's RV-10", RV12: "Van's RV-12", RV14: "Van's RV-14",
    AA5: 'Grumman Tiger / Cheetah', LNC4: 'Lancair IV', COL3: 'Cessna 350', COL4: 'Cessna 400',
    P180: 'Piaggio Avanti', SW4: 'Fairchild Metroliner', DHC6: 'Twin Otter',
    // Helicopters
    R22: 'Robinson R22', R44: 'Robinson R44', R66: 'Robinson R66',
    B06: 'Bell 206 JetRanger', B206: 'Bell 206', B407: 'Bell 407', B412: 'Bell 412', B429: 'Bell 429', B505: 'Bell 505',
    B212: 'Bell 212', B222: 'Bell 222', B47G: 'Bell 47',
    AS50: 'Airbus H125 / AS350', AS55: 'Airbus AS355', EC30: 'Airbus H130', EC35: 'Airbus H135',
    EC45: 'Airbus H145', H125: 'Airbus H125', H130: 'Airbus H130', H135: 'Airbus H135', H145: 'Airbus H145',
    H160: 'Airbus H160', BK17: 'MBB/Kawasaki BK117', A109: 'Leonardo AW109', A119: 'Leonardo AW119',
    A139: 'Leonardo AW139', S76: 'Sikorsky S-76', S92: 'Sikorsky S-92', H60: 'Sikorsky Black Hawk', UH60: 'Sikorsky UH-60 Black Hawk',
    MD52: 'MD 500', MD60: 'MD 600', MD90: 'MD 902 Explorer', EXPL: 'MD 902 Explorer', CH47: 'Boeing CH-47 Chinook', V22: 'Bell Boeing V-22 Osprey',
    // Military / trainers (NAS JRB Fort Worth / Alliance traffic)
    C130: 'Lockheed C-130 Hercules', C30J: 'Lockheed C-130J Super Hercules', C17: 'Boeing C-17 Globemaster',
    C5M: 'Lockheed C-5M Super Galaxy', K35R: 'Boeing KC-135 Stratotanker', KC46: 'Boeing KC-46 Pegasus',
    T38: 'Northrop T-38 Talon', T6: 'Beechcraft T-6 Texan II', T45: 'Boeing T-45 Goshawk',
    F16: 'F-16 Fighting Falcon', F18: 'F/A-18 Hornet', F18H: 'F/A-18 Hornet', F18S: 'F/A-18 Super Hornet',
    F35: 'F-35 Lightning II', P8: 'Boeing P-8 Poseidon',
  };

  function airline(callsignOrQuery) {
    const s = String(callsignOrQuery || '').replace(/[\s_-]+/g, '').toUpperCase();
    if (!s) return '';
    // Standard 3-letter ICAO airline callsign (e.g. AAL1234, UAE221, EJA412)
    let m = /^([A-Z]{3})\d{1,4}[A-Z]{0,2}$/.exec(s);
    if (m && AIRLINES_ICAO[m[1]]) return AIRLINES_ICAO[m[1]];
    // Standard 2-char IATA flight number (e.g. AA1234, EK221, 5X120)
    m = /^([A-Z0-9]{2})\d{1,4}[A-Z]?$/.exec(s);
    if (m && AIRLINES_IATA[m[1]]) return AIRLINES_IATA[m[1]];
    return '';
  }

  function model(icaoType) {
    const t = String(icaoType || '').trim().toUpperCase();
    return t ? (MODELS[t] || '') : '';
  }

  function describe(a) {
    if (!a) return { airline: '', model: '', line: '' };
    const air = airline(a.callsign) || airline(a.query);
    const mod = model(a.type || a.ac_type);
    const line = [air, mod].filter(Boolean).join(' · ');
    return { airline: air, model: mod, line };
  }

  const api = { airline, model, describe, AIRLINES_ICAO, AIRLINES_IATA, MODELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AircraftNames = api;
})(typeof self !== 'undefined' ? self : this);
