// Register service worker
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
}

// PWA Install Banner
let deferredPrompt = null;
const pwaBanner    = document.getElementById('pwa-banner');
const installBtn   = document.getElementById('pwa-install-btn');
const dismissBtn   = document.getElementById('pwa-dismiss-btn');

function showBanner() {
    if (sessionStorage.getItem('pwa-dismissed')) return;
    pwaBanner.hidden = false;
    document.body.classList.add('pwa-banner-visible');
}

function hideBanner() {
    pwaBanner.hidden = true;
    document.body.classList.remove('pwa-banner-visible');
}

// Android / Desktop Chrome — standard install prompt
window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    showBanner();
});

// iOS Safari — no beforeinstallprompt; detect standalone-capable browser
const isIos     = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isInApp   = window.navigator.standalone === true;
const isSafari  = /safari/i.test(navigator.userAgent) && !/chrome/i.test(navigator.userAgent);
if (isIos && !isInApp && isSafari) {
    // Show banner with iOS-specific instruction
    if (!sessionStorage.getItem('pwa-dismissed')) {
        pwaBanner.querySelector('.pwa-banner-text').textContent =
            'Add Via Mia to your Home Screen — tap Share then "Add to Home Screen"';
        installBtn.textContent = 'How?';
        installBtn.addEventListener('click', () => {
            alert('To install:\n1. Tap the Share button (box with arrow) at the bottom of Safari\n2. Scroll down and tap "Add to Home Screen"\n3. Tap "Add"');
        });
        showBanner();
    }
}

installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    hideBanner();
});

dismissBtn.addEventListener('click', () => {
    sessionStorage.setItem('pwa-dismissed', '1');
    hideBanner();
});

// Hide banner once app is installed
window.addEventListener('appinstalled', hideBanner);

document.addEventListener('DOMContentLoaded', () => {
    // Mobile menu toggle
    const mobileToggle = document.querySelector('.mobile-toggle');
    const mobileMenu = document.querySelector('.mobile-menu');
    const mobileOverlay = document.getElementById('mobileOverlay');

    function openMobileMenu() {
        mobileToggle.classList.add('active');
        mobileMenu.classList.add('active');
        mobileOverlay.classList.add('active');
        document.body.style.overflow = 'hidden';
    }

    function closeMobileMenu() {
        // Bail if the menu isn't open — otherwise the ESC handler below would
        // clear a scroll lock that the cart/checkout panels are relying on.
        if (!mobileMenu.classList.contains('active')) return;
        mobileToggle.classList.remove('active');
        mobileMenu.classList.remove('active');
        mobileOverlay.classList.remove('active');
        document.body.style.overflow = '';
    }

    mobileToggle.addEventListener('click', () => {
        if (mobileMenu.classList.contains('active')) {
            closeMobileMenu();
        } else {
            openMobileMenu();
        }
    });

    // Close on overlay click
    mobileOverlay.addEventListener('click', closeMobileMenu);

    // Close on ESC key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeMobileMenu();
    });

    // Close mobile menu when clicking a link
    const mobileLinks = document.querySelectorAll('.mobile-menu a');
    mobileLinks.forEach(link => {
        link.addEventListener('click', closeMobileMenu);
    });

    // Navbar scroll effect
    const navbar = document.querySelector('.navbar');
    
    window.addEventListener('scroll', () => {
        if (window.scrollY > 50) {
            navbar.classList.add('scrolled');
        } else {
            navbar.classList.remove('scrolled');
        }
    });

    // Smooth scrolling for anchor links
    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', function (e) {
            const targetId = this.getAttribute('href');
            if (targetId === '#') return;
            
            const targetElement = document.querySelector(targetId);
            if (targetElement) {
                e.preventDefault();
                const navbarHeight = document.querySelector('.navbar').offsetHeight;
                const targetPosition = targetElement.getBoundingClientRect().top + window.pageYOffset - navbarHeight;
                
                window.scrollTo({
                    top: targetPosition,
                    behavior: 'smooth'
                });
            }
        });
    });
    // Menu scroll spy
    const menuSections = document.querySelectorAll('.menu-section-target');
    const menuLinks = document.querySelectorAll('.menu-nav-link');

    if (menuSections.length > 0 && menuLinks.length > 0) {
        const observerOptions = {
            root: null,
            rootMargin: '-150px 0px -40% 0px',
            threshold: 0
        };

        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const targetId = entry.target.getAttribute('id');
                    menuLinks.forEach(link => {
                        link.classList.remove('active');
                        if (link.getAttribute('href') === '#' + targetId) {
                            link.classList.add('active');
                            // Scroll horizontal nav into view on mobile
                            if (window.innerWidth < 992) {
                                const nav = document.querySelector('.menu-nav');
                                const linkLeft = link.offsetLeft;
                                nav.scrollTo({
                                    left: linkLeft - 20,
                                    behavior: 'smooth'
                                });
                            }
                        }
                    });
                }
            });
        }, observerOptions);

        menuSections.forEach(section => {
            observer.observe(section);
        });
    }
});
