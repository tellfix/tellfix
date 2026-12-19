<?php
/**
 * What the plugin prints at the foot of a page, and where it prints nothing.
 *
 * @package Tellfix
 */

namespace Tellfix\Tests;

use Brain\Monkey\Filters;

final class OutputTest extends TestCase {

	private const KEY = 'pk_test_123';

	public function test_registers_both_footers(): void {
		\Tellfix_Output::register();
		$this->assertNotFalse( has_action( 'wp_footer', array( \Tellfix_Output::class, 'print_front_end' ) ) );
		$this->assertNotFalse( has_action( 'admin_footer', array( \Tellfix_Output::class, 'print_admin_area' ) ) );
	}

	public function test_prints_nothing_until_a_key_is_saved(): void {
		$this->assertSame( '', $this->footer() );
		$this->save( array( 'project_key' => 'not a key', 'front_end' => '1' ) );
		$this->assertSame( '', $this->footer() );
	}

	public function test_a_filter_cannot_load_it_without_a_key(): void {
		Filters\expectApplied( 'tellfix_should_load' )->andReturn( true );
		$this->assertSame( '', $this->footer() );
	}

	public function test_prints_the_tag_with_the_saved_settings(): void {
		$this->save(
			array(
				'project_key'      => self::KEY,
				'position'         => 'top-left',
				'theme'            => 'light',
				'feature_requests' => '1',
				'front_end'        => '1',
			)
		);
		$this->assertSame(
			'<script src="https://app.tellfix.app/widget.js" data-project="pk_test_123" data-endpoint="https://app.tellfix.app/ingest" data-position="top-left" data-theme="light" data-feature-requests="on"></script>' . "\n",
			$this->footer()
		);
	}

	public function test_turns_feature_requests_off(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1' ) );
		$this->assertStringContainsString( 'data-feature-requests="off"', $this->footer() );
	}

	public function test_own_button_mounts_and_names_the_selector(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'button' => 'own', 'mount' => '#report' ) );
		$out = $this->footer();
		$this->assertStringContainsString( 'data-mode="mount"', $out );
		$this->assertStringContainsString( 'data-mount="#report"', $out );

		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'button' => 'own' ) );
		$out = $this->footer();
		$this->assertStringContainsString( 'data-mode="mount"', $out );
		$this->assertStringNotContainsString( 'data-mount', $out );
	}

	public function test_floating_button_has_no_mode(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'mount' => '#report' ) );
		$out = $this->footer();
		$this->assertStringNotContainsString( 'data-mode', $out );
		$this->assertStringNotContainsString( 'data-mount', $out );
	}

	public function test_escapes_every_attribute(): void {
		// Saved straight to the option, past sanitize(), as another plugin could.
		$this->option = array(
			'project_key' => self::KEY,
			'button'      => 'own',
			'mount'       => '"><img src=x onerror=alert(1)>',
		);
		$out = $this->footer();
		$this->assertStringContainsString( 'data-mount="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"', $out );
		$this->assertStringNotContainsString( '<img', $out );
	}

	public function test_the_attributes_filter_can_point_at_another_server(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1' ) );
		Filters\expectApplied( 'tellfix_script_attributes' )->andReturnUsing(
			function ( $attributes ) {
				$attributes['src']           = 'https://feedback.example.com/widget.js';
				$attributes['data-endpoint'] = 'https://feedback.example.com/ingest';
				return $attributes;
			}
		);
		$out = $this->footer();
		$this->assertStringContainsString( 'src="https://feedback.example.com/widget.js"', $out );
		$this->assertStringContainsString( 'data-endpoint="https://feedback.example.com/ingest"', $out );
	}

	public function test_does_not_identify_unless_turned_on(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1' ) );
		$this->sign_in();
		$this->assertStringNotContainsString( 'identify', $this->footer() );
	}

	public function test_identifies_the_signed_in_user_after_the_tag(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'identify' => '1' ) );
		$this->sign_in();
		$lines = explode( "\n", trim( $this->footer() ) );
		$this->assertCount( 2, $lines );
		$this->assertStringStartsWith( '<script src=', $lines[0] );
		$this->assertSame(
			'<script>window.Tellfix && window.Tellfix.identify({"id":"7","email":"ada@example.com","name":"Ada Lovelace"});</script>',
			$lines[1]
		);
	}

	public function test_a_name_cannot_end_the_identify_script(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'identify' => '1' ) );
		$this->sign_in( array( 'subscriber' ), 'Eve</script><script>alert(1)</script> & co' );
		$out = $this->footer();
		$this->assertSame( 2, substr_count( $out, '</script>' ) );
		$this->assertStringContainsString( 'Eve\\u003C\\/script\\u003E\\u003Cscript\\u003Ealert(1)\\u003C\\/script\\u003E \\u0026 co', $out );
	}

	public function test_does_not_identify_a_visitor(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'identify' => '1' ) );
		$out = $this->footer();
		$this->assertStringContainsString( 'data-project', $out );
		$this->assertStringNotContainsString( 'identify', $out );
	}

	public function test_signed_in_only(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'audience' => 'logged_in' ) );
		$this->assertSame( '', $this->footer() );
		$this->sign_in();
		$this->assertStringContainsString( 'data-project', $this->footer() );
	}

	public function test_chosen_roles_only(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'audience' => 'roles', 'roles' => array( 'editor', 'administrator' ) ) );
		$this->assertSame( '', $this->footer() );
		$this->sign_in( array( 'subscriber' ) );
		$this->assertSame( '', $this->footer() );
		$this->sign_in( array( 'subscriber', 'editor' ) );
		$this->assertStringContainsString( 'data-project', $this->footer() );
	}

	public function test_roles_with_none_ticked_shows_nobody(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'audience' => 'roles' ) );
		$this->sign_in( array( 'administrator' ) );
		$this->assertSame( '', $this->footer() );
	}

	public function test_the_site_and_the_admin_area_are_separate_choices(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1' ) );
		$this->sign_in( array( 'editor' ) );
		$this->assertNotSame( '', $this->footer( 'front_end' ) );
		$this->assertSame( '', $this->footer( 'admin_area' ) );

		$this->save( array( 'project_key' => self::KEY, 'admin_area' => '1' ) );
		$this->assertSame( '', $this->footer( 'front_end' ) );
		$this->assertNotSame( '', $this->footer( 'admin_area' ) );
	}

	public function test_excludes_a_post_by_id(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'exclude' => "42\n/checkout" ) );
		$this->query = array( 'singular' => true, 'home' => false, 'id' => 42 );
		$this->assertSame( '', $this->footer() );
		$this->query['id'] = 43;
		$this->assertNotSame( '', $this->footer() );
	}

	public function test_an_id_counts_only_on_that_posts_own_page(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'exclude' => '42' ) );
		// An archive whose queried object (a term) has the same number.
		$this->query = array( 'singular' => false, 'home' => false, 'id' => 42 );
		$this->assertNotSame( '', $this->footer() );
	}

	public function test_excludes_the_posts_page_by_id(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'exclude' => '9' ) );
		$this->query = array( 'singular' => false, 'home' => true, 'id' => 9 );
		$this->assertSame( '', $this->footer() );
	}

	/**
	 * @dataProvider paths
	 */
	public function test_excludes_by_path( string $exclude, string $uri, bool $excluded ): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'exclude' => $exclude ) );
		$_SERVER['REQUEST_URI'] = $uri;
		$this->assertSame( $excluded, '' === $this->footer() );
	}

	/** @return array<string, array{string, string, bool}> */
	public function paths(): array {
		return array(
			'exact'                    => array( '/checkout', '/checkout', true ),
			'trailing slash'           => array( '/checkout', '/checkout/', true ),
			'query string'             => array( '/checkout/', '/checkout?step=2', true ),
			'another page'             => array( '/checkout', '/checkout-help', false ),
			'below an exact path'      => array( '/checkout', '/checkout/done', false ),
			'below a wildcard'         => array( '/members/*', '/members/ada/profile', true ),
			'the wildcard\'s parent'   => array( '/members/*', '/members', false ),
			'the home page'            => array( '/', '/', true ),
			'not the home page'        => array( '/', '/about', false ),
			'an encoded path'          => array( '/über', '/%C3%BCber', true ),
		);
	}

	public function test_the_exclude_list_does_not_apply_in_the_admin_area(): void {
		$this->save( array( 'project_key' => self::KEY, 'admin_area' => '1', 'exclude' => '/wp-admin/*' ) );
		$_SERVER['REQUEST_URI'] = '/wp-admin/edit.php';
		$this->sign_in( array( 'editor' ) );
		$this->assertNotSame( '', $this->footer( 'admin_area' ) );
	}

	public function test_an_unknown_context_prints_nothing(): void {
		$this->save( array( 'project_key' => self::KEY, 'front_end' => '1', 'admin_area' => '1' ) );
		$this->assertSame( '', $this->footer( 'login' ) );
	}
}
