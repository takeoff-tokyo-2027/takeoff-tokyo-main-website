import '../styles/newsletter.css';

export function NewsletterSection() {
  return (
    <section id="newsletter" className="newsletter-section" aria-labelledby="newsletter-title">
      <div className="site-container newsletter-container">
        <h2 id="newsletter-title" className="section-title">
          Newsletter
        </h2>

        <p className="newsletter-copy">
          Program updates, ticket drops and investor information for Takeoff Tokyo 2027.
        </p>

        <div className="newsletter-card">
          <iframe
            className="newsletter-embed"
            src="https://takeofftokyo.substack.com/embed"
            title="Subscribe to Takeoff Tokyo on Substack"
            width="480"
            height="320"
            loading="lazy"
          />
          {/*
          <p className="newsletter-note">
<<<<<<< HEAD
            {/*Subscriptions managed by Substack. Unsubscribe at any time.*/}
=======
             Subscriptions managed by Substack. Unsubscribe at any time.
>>>>>>> 58ea367 (newsletter section finetuning)
          </p>
          */}
        </div>
      </div>
    </section>
  );
}
