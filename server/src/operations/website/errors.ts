/** Why a website could not be read, in words for a school office. */
export type WebsiteProblem = 'bad_url' | 'not_public' | 'not_found' | 'down' | 'slow' | 'certificate' | 'robots' | 'refused' | 'not_a_page' | 'redirects' | 'parked' | 'empty';

const WORDS: Record<WebsiteProblem, string> = {
  bad_url: 'That does not look like a website link. Try something like www.yourschool.ac.ke',
  not_public: 'That link is not a public website, so we cannot open it.',
  not_found: 'We could not find that website. Check the spelling of the link.',
  down: 'Your website is not opening right now. Try again later, or ask the person who looks after it.',
  slow: 'Your website took too long to open. Try again in a few minutes.',
  certificate: 'Your website’s security certificate has a problem, so we did not open it. Ask the person who looks after it to renew it.',
  robots: 'Your website asks programs like ours not to read it, so we did not. You can type the details instead.',
  refused: 'Your website did not let us in. You can type the details instead.',
  not_a_page: 'That link opens a file, not a web page. Use the link to your home page.',
  redirects: 'That link keeps sending us to another address. Use the link to your home page.',
  parked: 'That address shows a notice from the hosting company, not your school. The website may have expired.',
  empty: 'We opened your website but found nothing we could use. You can type the details instead.',
};

export class WebsiteError extends Error {
  constructor(public code: WebsiteProblem) {
    super(WORDS[code]);
  }
}
